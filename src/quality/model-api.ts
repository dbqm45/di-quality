import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { TokenError, rolesIn, type Identity, type Verifier } from '../auth/oidc.ts';
import { ORGANIZATION_HEADER, UPLOAD_ROLES, tokenBuckets } from './api.ts';
import { hashToken, isUploadToken } from './model.ts';
import { SuiteServiceError } from '../suite-service.ts';
import type { ModelSource } from './model-gateway.ts';
import type { QualityStore } from './store.ts';

/**
 * GET /api/v1/model: the organization's model for `qa scenario draft --assist` (AN14, decision DS5; the source is
 * src/quality/model-gateway.ts). The same two credentials as POST /api/v1/executions:
 * - a project's upload token (`dqu_…`, CI): the organization is the project's;
 * - a person's access token from `qa login` (`di-quality-cli`): only a person, and only in an organization where they
 *   are an editor or admin of DI Quality (the organization pays for the model, so viewers do not draft with it); the
 *   only such organization, or the one named in `X-Quality-Organization` when there are several.
 * Answers, always `cache-control: no-store`:
 * - 200 `{ connection, gateway_token? }`: the address, how to authenticate, the detected protocol and the chosen
 *   models; with `auth: suite_token` also a token of DI Quality's model client for the gateway (no role, audience
 *   di-model-gateway only). Never a key: for `auth: app_key` the key is the caller's own (QA_AI_GATEWAY_KEY).
 * - 404 `{ error, organization }`: the organization set no model connection; `qa` uses its own settings.
 * - 503 `{ error }`: DI Identity could not be asked, refused DI Quality, or DI Quality has no model client for a
 *   gateway that wants a suite token; `qa` then drafts without the model, never with another one.
 * A token bucket per token or person (10 at once, then one every 6 s) runs before any other work. Nothing of a token
 * is logged.
 */

export const MODEL_BUCKET = { burst: 10, perSecond: 1 / 6 } as const;
const ORG = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface ModelApiInput {
  store: QualityStore;
  source: ModelSource;
  verifier?: Verifier;
  now?: () => number;
}

const refuse = (reply: FastifyReply, status: number, error: string, extra: Record<string, unknown> = {}) =>
  reply.code(status).header('cache-control', 'no-store').send({ error, ...extra });

export function modelRoutes(app: FastifyInstance, input: ModelApiInput): void {
  const now = input.now ?? Date.now;
  const buckets = tokenBuckets(MODEL_BUCKET);

  /** The organization the caller may use the model of, or null after answering the refusal. */
  const organizationOf = async (request: FastifyRequest, reply: FastifyReply): Promise<string | null> => {
    const header = request.headers.authorization ?? '';
    const value = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (isUploadToken(value)) {
      const hash = hashToken(value);
      const wait = buckets.take(hash, now());
      if (wait) {
        refuse(reply.header('retry-after', String(wait)), 429, 'too many requests from this token; try again later');
        return null;
      }
      const grant = await input.store.tokenGrant(hash, new Date(now()));
      if (!grant) {
        refuse(reply.header('www-authenticate', 'Bearer error="invalid_token"'), 401, 'the upload token is unknown, revoked or expired');
        return null;
      }
      return grant.project.organization;
    }
    if (!input.verifier || value.split('.').length !== 3) {
      refuse(reply.header('www-authenticate', 'Bearer'), 401, 'send a project upload token (Authorization: Bearer dqu_…) or sign in with qa login');
      return null;
    }
    let identity: Identity;
    try {
      identity = await input.verifier.verify(value);
    } catch (err) {
      if (!(err instanceof TokenError)) throw err;
      refuse(reply.header('www-authenticate', 'Bearer error="invalid_token"'), 401, `the sign-in is not valid (${err.message}): run qa login again`);
      return null;
    }
    if (identity.kind !== 'person') {
      refuse(reply, 403, 'only a person asks for the model with qa login; CI uses a project upload token');
      return null;
    }
    const wait = buckets.take(`person:${identity.sub}`, now());
    if (wait) {
      refuse(reply.header('retry-after', String(wait)), 429, 'too many requests from you; try again later');
      return null;
    }
    const mine = identity.organizations.filter((o) => ORG.test(o) && rolesIn(identity, o).some((r) => (UPLOAD_ROLES as readonly string[]).includes(r)));
    const named = request.headers[ORGANIZATION_HEADER];
    const asked = typeof named === 'string' && named.trim() ? named.trim() : null;
    if (asked !== null) {
      if (!mine.includes(asked)) {
        refuse(reply, 403, `you are not an editor or admin of DI Quality in the organization ${asked.slice(0, 64)}`);
        return null;
      }
      return asked;
    }
    if (mine.length === 1) return mine[0]!;
    if (!mine.length) refuse(reply, 403, 'you are not an editor or admin of DI Quality in any organization; ask an administrator of yours');
    else refuse(reply, 409, `you are an editor or admin in ${[...mine].sort().join(', ')}: name one with QA_QUALITY_ORG`);
    return null;
  };

  app.get('/api/v1/model', async (request, reply) => {
    const organization = await organizationOf(request, reply);
    if (organization === null) return reply;
    const found = await input.source.connection(organization);
    if (found.state === 'none') return refuse(reply, 404, 'the organization has no model connection', { organization });
    if (found.state === 'unavailable') {
      return refuse(reply.header('retry-after', '60'), 503, `the organization's model connection cannot be read: ${found.reason}`);
    }
    const { connection } = found;
    if (connection.auth !== 'suite_token') return reply.header('cache-control', 'no-store').send({ connection });
    let token;
    try {
      token = await input.source.gatewayToken(organization);
    } catch (err) {
      if (!(err instanceof SuiteServiceError) && !(err instanceof Error && (err.name === 'TimeoutError' || err.name === 'TypeError'))) throw err;
      request.log.warn({ reason: err instanceof SuiteServiceError ? err.message : err.name }, 'model gateway token failed');
      if (err instanceof SuiteServiceError && err.message.startsWith('the identity service has no scope ')) {
        return refuse(reply.header('retry-after', '60'), 503, `there is no gateway scope for the organization ${organization} in DI Identity: its administrator runs configure`);
      }
      return refuse(reply.header('retry-after', '60'), 503, 'DI Quality could not get a token for the gateway from DI Identity');
    }
    if (!token) return refuse(reply, 503, 'the gateway wants a suite token, and DI Quality has no model client (SUITE_MODEL_CLIENT_SECRET)');
    return reply.header('cache-control', 'no-store').send({ connection, gateway_token: token });
  });
}
