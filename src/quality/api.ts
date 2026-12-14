import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { MAX_UPLOAD_BYTES, UploadError, hashToken, isUploadToken, parseUpload } from './model.ts';
import type { QualityStore, TokenGrant } from './store.ts';

/**
 * POST /api/v1/executions: `qa` sends one finished run with a project's upload token (step Q2 of
 * docs/plan-quality-service.pl.md in dbqm45/qa-platform). The token alone decides the project, never the body; the
 * body is checked field by field (src/quality/model.ts) before anything is stored, and sending a run again replaces it.
 * A token bucket per token (60 at once, then 1 a second) runs before any database work. The answer is the run's address
 * in DI Quality, which `qa` hands on as the report's link. Nothing of a token or a run is logged.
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
}

const refuse = (reply: FastifyReply, status: number, error: string) => reply.code(status).header('cache-control', 'no-store').send({ error });

export function executionRoutes(app: FastifyInstance, input: ApiInput): void {
  const now = input.now ?? Date.now;
  const origin = new URL(input.publicUrl).origin;
  const buckets = tokenBuckets();

  const grants = new WeakMap<FastifyRequest, TokenGrant>();

  // The token is checked before the body is read, so a request without a working token never costs a 20 MB parse.
  const checkToken = async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers.authorization ?? '';
    const value = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!isUploadToken(value)) {
      return refuse(reply.header('www-authenticate', 'Bearer'), 401, 'send a project upload token: Authorization: Bearer dqu_…');
    }
    const hash = hashToken(value);
    const wait = buckets.take(hash, now());
    if (wait) return refuse(reply.header('retry-after', String(wait)), 429, 'too many runs from this token; try again later');
    const grant = await input.store.tokenGrant(hash, new Date(now()));
    if (!grant) {
      return refuse(reply.header('www-authenticate', 'Bearer error="invalid_token"'), 401, 'the upload token is unknown, revoked or expired');
    }
    grants.set(request, grant);
  };

  app.post('/api/v1/executions', { bodyLimit: MAX_UPLOAD_BYTES, onRequest: checkToken }, async (request: FastifyRequest, reply: FastifyReply) => {
    const grant = grants.get(request)!;
    let upload;
    try {
      upload = parseUpload(request.body);
    } catch (err) {
      if (err instanceof UploadError) return refuse(reply, err.status, err.message);
      throw err;
    }
    if (upload.projectId !== grant.project.slug) {
      return refuse(reply, 422, `the run belongs to project ${upload.projectId} (qa.yaml), the token to project ${grant.project.slug}`);
    }
    const created = await input.store.saveExecution(grant, upload.record, upload.files, upload.criteria, new Date(now()));
    request.log.info({ project: grant.project.slug, organization: grant.project.organization, created }, 'run received');
    const url = `${origin}/o/${grant.project.organization}/p/${grant.project.slug}/e/${encodeURIComponent(upload.record.id)}`;
    return reply.code(created ? 201 : 200).header('cache-control', 'no-store').send({ url });
  });
}
