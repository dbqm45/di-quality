import { buildApp } from '../src/app.ts';
import { createVerifier } from '../src/auth/oidc.ts';
import { SESSION_COOKIE } from '../src/web/routes.ts';
import { memoryQualityStore } from '../src/quality/store.ts';
import { memorySessionStore } from '../src/web/sessions.ts';
import type { SuiteAppsList } from '../src/web/suite-apps.ts';
import type { DefinitionSource } from '../src/quality/definition.ts';
import { AUDIENCE, ISSUER, JWKS, token } from './helpers.ts';

/** The browser pages' fixtures: a fake identity service, the app with its routes, a whole sign-in. Shared with browser-test/. */
export const PUBLIC = 'https://quality.example.test';
export const perOrg = (orgs: Record<string, string[]>) =>
  Object.fromEntries(Object.entries(orgs).map(([o, roles]) => [o, { resource_access: { [AUDIENCE]: { roles } } }]));

/** A fake identity service: discovery and the token endpoint; the access token it hands out is `accessToken`. */
export function setup(over: { accessToken?: string; tokenStatus?: number; apps?: SuiteAppsList | null; now?: () => number; publicUrl?: string; definition?: DefinitionSource; tokenKey?: Buffer | null } = {}) {
  const calls: { url: string; body?: string }[] = [];
  const fetchImpl = (async (url: string | URL, init: RequestInit = {}) => {
    const u = String(url);
    calls.push({ url: u, body: init.body as string | undefined });
    if (u === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({ issuer: ISSUER, authorization_endpoint: `${ISSUER}/protocol/openid-connect/auth`, token_endpoint: `${ISSUER}/protocol/openid-connect/token` });
    }
    if (u === `${ISSUER}/protocol/openid-connect/token`) {
      return Response.json({ access_token: over.accessToken ?? token({ organization: perOrg({ acme: ['editor'], globex: ['viewer'], initech: [] }) }) }, { status: over.tokenStatus ?? 200 });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  const sessions = memorySessionStore();
  const store = memoryQualityStore();
  const askedApps: string[] = [];
  const app = buildApp({
    version: '0.1.0',
    verifier: createVerifier({ issuer: ISSUER, audience: AUDIENCE, serviceClients: ['di-channels'], authorizedParties: ['di-quality-cli'], fetchJwks: async () => JWKS }),
    checkDatabase: async () => {},
    web: {
      issuer: ISSUER, clientId: AUDIENCE, clientSecret: 'client-secret', publicUrl: over.publicUrl ?? PUBLIC, sessions, fetchImpl, store, retentionDays: 90, now: over.now,
      suiteApps: { forPerson: async (org, sub) => { askedApps.push(`${org} ${sub}`); return over.apps === undefined ? null : over.apps; } },
      definition: over.definition,
      tokenKey: over.tokenKey,
    },
    api: { store, publicUrl: over.publicUrl ?? PUBLIC, now: over.now },
  });
  return { app, calls, sessions, askedApps, store };
}

export const setCookies = (res: { headers: Record<string, unknown> }) => [res.headers['set-cookie'] ?? []].flat() as string[];
export const cookieValue = (res: { headers: Record<string, unknown> }, name: string) =>
  setCookies(res).map((c) => c.split(';')[0]!).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

/** Runs the whole sign-in and gives the session cookie. */
export async function signIn(s: ReturnType<typeof setup>) {
  const login = await s.app.inject({ url: '/login' });
  const state = new URL(login.headers.location as string).searchParams.get('state')!;
  const res = await s.app.inject({ url: `/callback?state=${state}&code=abc`, headers: { cookie: `dq_login=${state}` } });
  return { res, cookie: cookieValue(res, SESSION_COOKIE) };
}

