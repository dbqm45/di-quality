import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { TokenError, bearer, rolesIn, type Identity, type Verifier } from './auth/oidc.ts';
import { errorForLog, requestForLog } from './logging.ts';
import { executionRoutes, type ApiInput } from './quality/api.ts';
import { modelRoutes, type ModelApiInput } from './quality/model-api.ts';
import { webRoutes, type WebInput } from './web/routes.ts';

declare module 'fastify' {
  interface FastifyRequest {
    identity?: Identity;
  }
}

export interface AppInput {
  version: string;
  verifier: Verifier;
  /** Throws when the database does not answer; GET /health reports it. */
  checkDatabase: () => Promise<void>;
  /** The pages for people in a browser (sign-in through the suite, the shell); left out, the service has only its API. */
  web?: Omit<WebInput, 'verifier'>;
  /** POST /api/v1/executions: runs `qa` sends with a project's upload token or a person's sign-in; left out, none. */
  api?: ApiInput;
  /** GET /api/v1/model: the organization's model for `qa --assist`, with the same credentials as the runs; left out, none. */
  model?: Omit<ModelApiInput, 'verifier'>;
  /** Fastify's logger, to standard output or to a stream (tests); off when left out. What it may write: src/logging.ts. */
  logger?: boolean | { write(line: string): void };
}

const BODY_LIMIT = 1024 * 1024;

/**
 * Builds the service. Kept apart from `server.ts`, so tests drive it with `app.inject()` and no network.
 * Routes: GET /health, GET /api/me (any signed-in identity), POST /api/v1/executions (src/quality/api.ts, an upload
 * token or a person's token from qa login), GET /api/v1/model (src/quality/model-api.ts, the same credentials) and the
 * pages of src/web/routes.ts.
 * Protect API routes with `requireIdentity` and, where needed, `requireRoleIn`.
 */
export function buildApp(input: AppInput): FastifyInstance {
  const app = Fastify({
    bodyLimit: BODY_LIMIT,
    logger: input.logger
      ? { serializers: { req: requestForLog, err: errorForLog }, ...(input.logger === true ? {} : { stream: input.logger }) }
      : false,
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, request, reply) => {
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) request.log.error({ err }, 'request failed');
    void reply.code(status).send({ error: status === 500 ? 'internal error' : err.message });
  });

  // The answer Fastify gives by itself; its own handler would also write the address to the log.
  app.setNotFoundHandler((request, reply) => {
    void reply.code(404).send({ message: `Route ${request.method}:${request.raw.url} not found`, error: 'Not Found', statusCode: 404 });
  });

  app.get('/health', async (_request, reply) => {
    try {
      await input.checkDatabase();
      return { status: 'ok', version: input.version, database: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'degraded', version: input.version, database: 'unavailable' });
    }
  });

  app.get('/api/me', { preHandler: requireIdentity(input.verifier) }, async (request) => request.identity);

  if (input.api) executionRoutes(app, { ...input.api, verifier: input.api.verifier ?? input.verifier });
  if (input.model) modelRoutes(app, { ...input.model, verifier: input.verifier });
  if (input.web) webRoutes(app, { ...input.web, verifier: input.verifier });

  return app;
}

const headerOf = (request: FastifyRequest, name: string): string | undefined => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** Accepts only requests with a valid access token from the suite identity service; sets `request.identity`. */
export function requireIdentity(verifier: Verifier) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const token = bearer(headerOf(request, 'authorization'));
    if (!token) {
      await reply.code(401).header('www-authenticate', 'Bearer').send({ error: 'sign in through the suite identity service' });
      return;
    }
    try {
      request.identity = await verifier.verify(token);
    } catch (err) {
      if (!(err instanceof TokenError)) throw err;
      await reply.code(401).header('www-authenticate', 'Bearer error="invalid_token"').send({ error: err.message });
    }
  };
}

/**
 * After `requireIdentity`: accepts only a person, never an agent (DI4). Use it on every route that approves a gate or
 * records a decision that needs a human, whatever the roles.
 */
export function requireHuman() {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (request.identity?.kind !== 'person') {
      await reply.code(403).send({ error: 'only a person can do this, not an agent' });
    }
  };
}

/** After `requireIdentity`: accepts only another suite application's service account (ADR 17 §2.4). */
export function requireService() {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (request.identity?.kind !== 'service') {
      await reply.code(403).send({ error: 'only a suite application can call this' });
    }
  };
}

/**
 * After `requireIdentity`: accepts only identities with one of the roles of this application in the organization
 * `organizationOf` names for this request (a route parameter, the service's own organization…); 403 when it names
 * none. Prefer it to `requireRole`, whose roles are realm-wide.
 */
export function requireRoleIn(organizationOf: (request: FastifyRequest) => string | undefined, ...roles: string[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const organization = organizationOf(request);
    const held = request.identity && organization ? rolesIn(request.identity, organization) : [];
    if (!held.some((r) => roles.includes(r))) {
      await reply.code(403).send({ error: `needs one of the roles in this organization: ${roles.join(', ')}` });
    }
  };
}

/**
 * After `requireIdentity`: accepts only identities with one of this application's realm-wide roles — in the suite,
 * service accounts of other applications (ADR 17 §2.4). People and agents: `requireRoleIn`.
 */
export function requireRole(...roles: string[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!request.identity?.roles.some((r) => roles.includes(r))) {
      await reply.code(403).send({ error: `needs one of the roles: ${roles.join(', ')}` });
    }
  };
}
