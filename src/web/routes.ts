import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { TokenError, rolesIn, type Verifier } from '../auth/oidc.ts';
import { WEB_ASSETS } from './assets.ts';
import { ROLES, page, projectsBody, refusal, signInPage } from './pages.ts';
import type { Session, SessionStore } from './sessions.ts';
import type { SuiteAppsSource } from './suite-apps.ts';

/**
 * DI Quality in a browser (step Q1 of docs/plan-quality-service.pl.md in dbqm45/qa-platform): sign-in through the
 * suite (its own confidential client `di-quality`, code flow with PKCE, no e-mail scope: DI3), the access token checked
 * by the template's verifier, only a person (never an agent or a service account), and only the organizations where the
 * token gives one of DI Quality's roles. Sessions live in the store (only a SHA-256 of the cookie value); sign-out needs
 * the session's form token and this origin. Same pattern as DI Identity's admin console.
 */
export const SESSION_COOKIE = 'dq_session';
export const LOGIN_COOKIE = 'dq_login';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_TTL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 5000;
const DISCOVERY_MS = 60 * 60 * 1000;
const MAX_PENDING = 1000;
/** The contract's organization alias (applications.schema.json). */
const ORG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface WebInput {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The service's public origin; the identity service sends people back to <origin>/callback. */
  publicUrl: string;
  /** Checks access tokens issued to `clientId`. */
  verifier: Verifier;
  sessions: SessionStore;
  /** The suite's app switcher; without it the menu shows DI Quality alone. */
  suiteApps?: SuiteAppsSource;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const random = () => randomBytes(32).toString('base64url');
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function cookie(request: FastifyRequest, name: string): string {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      try {
        return decodeURIComponent(v.join('='));
      } catch {
        return '';
      }
    }
  }
  return '';
}

export const PAGE_CSP = "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

export function webRoutes(app: FastifyInstance, input: WebInput): void {
  const now = input.now ?? Date.now;
  const fetchImpl = input.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const origin = new URL(input.publicUrl).origin;
  const secure = origin.startsWith('https://') ? '; Secure' : '';
  const redirectUri = `${origin}/callback`;
  const pending = new Map<string, { verifier: string; expires: number }>();
  let discovery: { authorization_endpoint: string; token_endpoint: string; at: number } | null = null;

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  const discover = async () => {
    if (discovery && now() - discovery.at < DISCOVERY_MS) return discovery;
    const res = await fetchImpl(`${input.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    const meta = (await res.json()) as Record<string, unknown>;
    const issuerOrigin = new URL(input.issuer).origin;
    const own = (v: unknown): v is string => typeof v === 'string' && v.startsWith(`${issuerOrigin}/`);
    if (!res.ok || meta.issuer !== input.issuer || !own(meta.authorization_endpoint) || !own(meta.token_endpoint)) {
      throw new Error('the identity service metadata does not match the issuer');
    }
    discovery = { authorization_endpoint: meta.authorization_endpoint, token_endpoint: meta.token_endpoint, at: now() };
    return discovery;
  };

  const html = (reply: FastifyReply, status: number, body: string) =>
    reply
      .code(status)
      .header('content-type', 'text/html; charset=utf-8')
      .header('content-security-policy', PAGE_CSP)
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'same-origin')
      .header('cache-control', 'no-store')
      .send(body);

  const sessionOf = async (request: FastifyRequest): Promise<{ idHash: string; session: Session } | null> => {
    const id = cookie(request, SESSION_COOKIE);
    if (!id) return null;
    const idHash = sha256(id);
    const session = await input.sessions.get(idHash, new Date(now()));
    return session ? { idHash, session } : null;
  };

  const firstOrg = (session: Session) => Object.keys(session.roles).sort()[0];

  // --- sign-in ---

  app.get('/', async (request, reply) => {
    const found = await sessionOf(request);
    if (!found) return html(reply, 200, signInPage());
    const org = firstOrg(found.session);
    return org ? reply.redirect(`/o/${org}`) : html(reply, 403, refusal('You hold no role in DI Quality in any organization.'));
  });

  app.get('/login', async (request, reply) => {
    let meta;
    try {
      meta = await discover();
    } catch (err) {
      request.log.warn({ err: (err as Error).message }, 'the suite identity service is not reachable');
      return html(reply, 502, refusal('The suite identity service is not reachable. Try again in a moment.'));
    }
    for (const [k, v] of pending) if (v.expires < now()) pending.delete(k);
    if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
    const state = random();
    const verifier = random();
    pending.set(state, { verifier, expires: now() + LOGIN_TTL_MS });
    const url = new URL(meta.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: input.clientId, response_type: 'code', scope: 'openid profile organization:*', redirect_uri: redirectUri, state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString();
    reply.header('set-cookie', `${LOGIN_COOKIE}=${state}; Path=/callback; Max-Age=${LOGIN_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`);
    return reply.redirect(url.toString());
  });

  app.get('/callback', async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const state = typeof q.state === 'string' ? q.state : '';
    const code = typeof q.code === 'string' ? q.code : '';
    reply.header('set-cookie', `${LOGIN_COOKIE}=; Path=/callback; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
    const entry = state ? pending.get(state) : undefined;
    if (state) pending.delete(state);
    const fromCookie = cookie(request, LOGIN_COOKIE);
    if (!entry || !fromCookie || !same(fromCookie, state) || entry.expires < now() || !code) {
      return html(reply, 400, refusal('The sign-in expired or did not start here. <a href="/login">Sign in again</a>.', true));
    }
    let identity;
    try {
      const meta = await discover();
      const res = await fetchImpl(meta.token_endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: input.clientId, client_secret: input.clientSecret, code_verifier: entry.verifier }).toString(),
      });
      const tokens = (await res.json()) as { access_token?: unknown };
      if (!res.ok || typeof tokens.access_token !== 'string') throw new TokenError('the identity service did not accept the sign-in');
      identity = await input.verifier.verify(tokens.access_token);
    } catch (err) {
      request.log.warn({ err: (err as Error).message }, 'sign-in through the suite failed');
      return html(reply, 502, refusal('The sign-in through the suite failed. <a href="/login">Try again</a>.', true));
    }
    if (identity.kind !== 'person') return html(reply, 403, refusal('DI Quality is for people; an agent or an application cannot sign in here.'));
    // Only the organizations where the token gives one of DI Quality's roles (roles per organization).
    const roles: Record<string, string[]> = {};
    for (const org of identity.organizations) {
      const held = rolesIn(identity, org).filter((r) => (ROLES as readonly string[]).includes(r));
      if (ORG.test(org) && held.length) roles[org] = held;
    }
    if (!Object.keys(roles).length) {
      return html(reply, 403, refusal('You hold no role in DI Quality in any organization. Ask an administrator of your organization for one (viewer, editor or admin).'));
    }
    const id = random();
    await input.sessions.save(sha256(id), { sub: identity.sub, name: identity.name, roles, csrf: random(), expiresAt: new Date(now() + SESSION_TTL_MS) });
    reply.header('set-cookie', `${SESSION_COOKIE}=${id}; Path=/; Max-Age=${SESSION_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`);
    return reply.redirect('/');
  });

  app.post('/logout', async (request, reply) => {
    const found = await sessionOf(request);
    if (!found) return reply.redirect('/', 303);
    const from = request.headers.origin ?? request.headers.referer ?? '';
    let fromOrigin = '';
    try {
      fromOrigin = new URL(from).origin;
    } catch {
      // no usable origin: refused below
    }
    if (fromOrigin !== origin) return html(reply, 403, refusal('This sign-out did not come from DI Quality.'));
    const csrf = String((request.body as Record<string, unknown> | undefined)?.csrf ?? '');
    if (!same(csrf, found.session.csrf)) return html(reply, 403, refusal('The form expired. Open the page again.'));
    await input.sessions.end(found.idHash);
    reply.header('set-cookie', `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
    return reply.redirect('/', 303);
  });

  // --- pages ---

  // The stylesheet (its name carries a hash of its content), the fonts and the marks: public, cached for good.
  app.get('/assets/:name', async (request, reply) => {
    const asset = WEB_ASSETS.assets.get((request.params as { name: string }).name);
    if (!asset) return reply.code(404).header('content-type', 'text/plain; charset=utf-8').send('Not found');
    return reply
      .header('content-type', asset.type)
      .header('cache-control', 'public, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      .header('cross-origin-resource-policy', 'same-origin')
      .send(asset.body);
  });

  app.get('/o/:org', async (request, reply) => {
    const found = await sessionOf(request);
    if (!found) return reply.redirect('/');
    const { org } = request.params as { org: string };
    // Another organization, or one where the person holds no role, is not there for them.
    if (!Object.hasOwn(found.session.roles, org)) return html(reply, 404, refusal('No such organization.'));
    const apps = input.suiteApps ? await input.suiteApps.forPerson(org, found.session.sub) : null;
    return html(reply, 200, page({ session: found.session, org, section: 'projects', apps }, projectsBody(org)));
  });
}
