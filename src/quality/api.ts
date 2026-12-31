import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { TokenError, rolesIn, type Identity, type Verifier } from '../auth/oidc.ts';
import { MAX_UPLOAD_BYTES, UploadError, hashToken, isUploadToken, parseUpload } from './model.ts';
import type { QualityStore, TokenGrant, UploadGrant } from './store.ts';
import { knownFlaky, windowStart } from './trust.ts';

/**
 * POST /api/v1/executions: `qa` sends one finished run (step Q2 of docs/plan-quality-service.pl.md in
 * dbqm45/qa-platform), with one of two credentials:
 * - a project's upload token (`dqu_…`, CI): the token alone decides the project, never the body;
 * - a person's access token from the suite (`qa login` on a laptop, client `di-quality-cli`, which has to be in
 *   OIDC_AUTHORIZED_PARTIES): only a person, never an agent or a service account, and only into a project of an
 *   organization where they are an editor or admin. The project is `execution.project_id` of the body; its organization
 *   is the one of those holding a project with that id, or the `X-Quality-Organization` header when there are several.
 *   The person's name is the run's `started_by` and its actor in the project's history.
 * Either credential is checked before the body is read; the body is checked field by field (src/quality/model.ts)
 * before anything is stored, and sending a run again replaces it. A token bucket per token or person (60 at once, then 1
 * a second) runs before any database work. The answer is the run's address in DI Quality, which `qa` hands on as the
 * report's link. Nothing of a token or a run is logged.
 */

export const BUCKET = { burst: 60, perSecond: 1 } as const;
const MAX_BUCKETS = 10_000;

/** One token bucket per key; when there are too many keys the oldest goes (memory stays bounded). */
export function tokenBuckets(limits: { burst: number; perSecond: number } = BUCKET) {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    /** 0 when the request may go now, else the seconds to wait. */
    take(key: string, now: number): number {
      const b = buckets.get(key) ?? { tokens: limits.burst, at: now };
      buckets.delete(key);
      b.tokens = Math.min(limits.burst, b.tokens + ((now - b.at) / 1000) * limits.perSecond);
      b.at = now;
      if (buckets.size >= MAX_BUCKETS) buckets.delete(buckets.keys().next().value!);
      buckets.set(key, b);
      if (b.tokens >= 1) {
        b.tokens -= 1;
        return 0;
      }
      return Math.ceil((1 - b.tokens) / limits.perSecond);
    },
  };
}

export interface ApiInput {
  store: QualityStore;
  publicUrl: string;
  now?: () => number;
  /** Verifies a person's access token; without it only upload tokens are taken. */
  verifier?: Verifier;
}

/** The roles that may send runs, as they may make upload tokens. */
export const UPLOAD_ROLES = ['editor', 'admin'] as const;
const ORG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A credential that passed: a project's token, or a person with the one organization they may send runs to. */
type Sender = { kind: 'token'; grant: TokenGrant } | { kind: 'person'; identity: Identity; organization: string };

/**
 * The one organization where a person's access token makes them an editor or admin of DI Quality, or the refusal.
 * A person token works in one organization (decision 2 of docs/plan-wielodostepnosc.md): a token naming several asks
 * for `qa login --organization`; nothing in the request chooses among them.
 */
export function uploadOrganization(identity: Identity): { organization: string } | { status: 403 | 409; error: string } {
  const mine = identity.organizations.filter((o) => ORG.test(o) && rolesIn(identity, o).some((r) => (UPLOAD_ROLES as readonly string[]).includes(r)));
  if (mine.length === 1) return { organization: mine[0]! };
  if (!mine.length) return { status: 403, error: 'you are not an editor or admin of DI Quality in any organization; ask an administrator of yours' };
  return {
    status: 409,
    error: `you are an editor or admin of DI Quality in ${[...mine].sort().join(', ')}; a sign-in works in one: run qa login --organization <alias>`,
  };
}

const refuse = (reply: FastifyReply, status: number, error: string) => reply.code(status).header('cache-control', 'no-store').send({ error });

export function executionRoutes(app: FastifyInstance, input: ApiInput): void {
  const now = input.now ?? Date.now;
  const origin = new URL(input.publicUrl).origin;
  const buckets = tokenBuckets();

  const senders = new WeakMap<FastifyRequest, Sender>();

  const checkPerson = async (request: FastifyRequest, reply: FastifyReply, value: string) => {
    let identity: Identity;
    try {
      identity = await input.verifier!.verify(value);
    } catch (err) {
      if (!(err instanceof TokenError)) throw err;
      return refuse(reply.header('www-authenticate', 'Bearer error="invalid_token"'), 401, `the sign-in is not valid (${err.message}): run qa login again`);
    }
    if (identity.kind !== 'person') return refuse(reply, 403, 'only a person sends runs with qa login; an agent or an application uses an upload token');
    const wait = buckets.take(`person:${identity.sub}`, now());
    if (wait) return refuse(reply.header('retry-after', String(wait)), 429, 'too many runs from you; try again later');
    const chosen = uploadOrganization(identity);
    if ('error' in chosen) return refuse(reply, chosen.status, chosen.status === 403 ? `${chosen.error}, or use an upload token` : chosen.error);
    senders.set(request, { kind: 'person', identity, organization: chosen.organization });
  };

  // The credential is checked before the body is read, so a request without a working one never costs a 20 MB parse.
  const checkToken = async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers.authorization ?? '';
    const value = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!isUploadToken(value)) {
      if (input.verifier && value.split('.').length === 3) return checkPerson(request, reply, value);
      return refuse(reply.header('www-authenticate', 'Bearer'), 401, 'send a project upload token (Authorization: Bearer dqu_…) or sign in with qa login');
    }
    const hash = hashToken(value);
    const wait = buckets.take(hash, now());
    if (wait) return refuse(reply.header('retry-after', String(wait)), 429, 'too many runs from this token; try again later');
    const grant = await input.store.tokenGrant(hash, new Date(now()));
    if (!grant) {
      return refuse(reply.header('www-authenticate', 'Bearer error="invalid_token"'), 401, 'the upload token is unknown, revoked or expired');
    }
    senders.set(request, { kind: 'token', grant });
  };

  /** The project a person's run goes to: the project with that id in their one organization. */
  const personGrant = async (reply: FastifyReply, sender: Extract<Sender, { kind: 'person' }>, slug: string): Promise<UploadGrant | null> => {
    const p = await input.store.project(sender.organization, slug);
    if (!p) {
      refuse(reply, 404, `the organization ${sender.organization} has no project ${slug} (qa.yaml); an editor creates it in DI Quality first`);
      return null;
    }
    return { project: { id: p.id, organization: p.organization, slug: p.slug }, tokenId: null, person: sender.identity.name };
  };

  app.post('/api/v1/executions', { bodyLimit: MAX_UPLOAD_BYTES, onRequest: checkToken }, async (request: FastifyRequest, reply: FastifyReply) => {
    const sender = senders.get(request)!;
    let upload;
    try {
      upload = parseUpload(request.body);
    } catch (err) {
      if (err instanceof UploadError) return refuse(reply, err.status, err.message);
      throw err;
    }
    let grant: UploadGrant;
    if (sender.kind === 'token') {
      grant = sender.grant;
      if (upload.projectId !== grant.project.slug) {
        return refuse(reply, 422, `the run belongs to project ${upload.projectId} (qa.yaml), the token to project ${grant.project.slug}`);
      }
    } else {
      const found = await personGrant(reply, sender, upload.projectId);
      if (!found) return reply;
      grant = found;
      // Who started it is who signed in, whatever the body says.
      upload.record.startedBy = sender.identity.name;
    }
    const at = new Date(now());
    const created = await input.store.saveExecution(grant, upload.record, upload.files, upload.criteria, upload.cases, at);
    // DV8: the failed test cases of this run that earlier runs had already shown flaky (qa puts them in failures[].flaky).
    const run = { id: upload.record.id, environment: upload.record.environment, uploadedAt: at };
    const own = upload.cases.map((c) => ({ ...c, runId: run.id, uploadedAt: at, environment: run.environment, commit: upload.record.commit }));
    const failed = upload.cases.filter((c) => c.status === 'failed' || c.status === 'error').map((c) => c.testCase);
    const earlier = failed.length ? await input.store.trustData(grant.project.id, windowStart(at), { environment: run.environment, testCases: failed }) : null;
    const flaky = earlier ? knownFlaky(run, own, earlier.cases) : [];
    request.log.info({ project: grant.project.slug, organization: grant.project.organization, created, via: sender.kind, flaky: flaky.length }, 'run received');
    const url = `${origin}/o/${grant.project.organization}/p/${grant.project.slug}/e/${encodeURIComponent(upload.record.id)}`;
    return reply.code(created ? 201 : 200).header('cache-control', 'no-store').send({ url, flaky });
  });
}
