import type { FastifyRequest } from 'fastify';

/**
 * What the service's log may hold (docs/plan-wielodostepnosc.md, step 3): which route was asked and how it ended, never
 * the address itself. An address names an organization, a project and a run, also when the person asking has no right to
 * them, and the way back from the sign-in carries its one-time code. Errors keep where they came from and lose the
 * messages of libraries: Postgres, the network and JSON.parse quote the value they failed on.
 */

/** A request as its method and its route's pattern (`/o/:org/p/:slug`); null when the service has no such route. */
export const requestForLog = (request: FastifyRequest) => ({
  method: request.method,
  route: request.routeOptions?.url ?? null,
  remoteAddress: request.ip,
});

const text = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined);

export interface LoggedError {
  type: string;
  message: string;
  stack: string;
  [field: string]: unknown;
}

export const MESSAGE_LEFT_OUT = '(message left out: it may quote a value)';

/**
 * An error with its type, code, stack frames and, from Postgres, the table and the constraint. The message stays only
 * for this service's own errors, which are written without values; an error with a code (Postgres, Node, Fastify) or
 * from JSON.parse goes without it. A reason given as text is kept.
 */
export function errorForLog(err: Error): LoggedError {
  if (!(err instanceof Error)) return err;
  const { code, table, constraint } = err as Error & Record<string, unknown>;
  const foreign = code !== undefined || err instanceof SyntaxError;
  const stack = err.stack ?? '';
  const at = stack.indexOf(err.message);
  const frames = (at < 0 ? stack : stack.slice(at + err.message.length)).split('\n').filter((line) => /^\s+at /.test(line));
  return {
    type: err.name,
    code: text(code),
    message: foreign ? MESSAGE_LEFT_OUT : err.message,
    table: text(table),
    constraint: text(constraint),
    stack: frames.join('\n'),
    cause: err.cause instanceof Error ? errorForLog(err.cause) : undefined,
  };
}
