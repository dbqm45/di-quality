import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { createVerifier } from '../src/auth/oidc.ts';
import { STYLESHEET } from '../src/web/assets.ts';
import { PAGE_CSP, SESSION_COOKIE } from '../src/web/routes.ts';
import { memoryQualityStore } from '../src/quality/store.ts';
import { memorySessionStore } from '../src/web/sessions.ts';
import { AUDIENCE, ISSUER, JWKS, agentToken, serviceToken, token } from './helpers.ts';
import { PUBLIC, perOrg, setCookies, setup, signIn } from './web-fixtures.ts';

test('without a session the start page offers the suite sign-in, in the suite look and under the CSP', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-security-policy'], PAGE_CSP);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.match(res.body, /<html lang="en">/);
  assert.match(res.body, /href="\/login"/);
  assert.ok(res.body.includes(`href="${STYLESHEET}"`));
  assert.doesNotMatch(res.body, /<script|style=/);
  // The tab icon is DI Quality's mark from this service, so no browser asks for /favicon.ico and gets a 404.
  const icon = /<link rel="icon" href="([^"]+)" type="image\/svg\+xml">/.exec(res.body)?.[1];
  assert.equal(icon, '/assets/mark-di-quality.svg');
  const mark = await app.inject({ url: icon });
  assert.equal(mark.statusCode, 200);
  assert.match(String(mark.headers['content-type']), /^image\/svg\+xml/);
  assert.equal((await app.inject({ url: '/o/acme' })).headers.location, '/');
});

test('the sign-in asks the suite with PKCE and without the e-mail scope', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/login' });
  assert.equal(res.statusCode, 302);
  const url = new URL(res.headers.location as string);
  assert.equal(url.origin + url.pathname, `${ISSUER}/protocol/openid-connect/auth`);
  assert.equal(url.searchParams.get('client_id'), AUDIENCE);
  assert.equal(url.searchParams.get('scope'), 'openid profile organization:*');
  assert.equal(url.searchParams.get('redirect_uri'), `${PUBLIC}/callback`);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  const state = url.searchParams.get('state')!;
  assert.match(setCookies(res)[0]!, new RegExp(`^dq_login=${state}; Path=/callback; Max-Age=600; HttpOnly; SameSite=Lax; Secure$`));
});

test('a person signs in and lands on the projects of their first organization with a DI Quality role', async () => {
  const s = setup({ apps: { organization: 'acme', applications: [
    { app: 'di-quality', name: 'DI Quality', url: 'https://quality.example.test', access: true },
    { app: 'di-decision', name: 'DI Decision', url: 'https://decision.example.test', access: true },
    { app: 'di-release', name: 'DI Release', url: null, access: true },
    { app: 'di-definition', name: 'DI Definition', url: 'https://definition.example.test', access: false },
  ] } });
  const { res, cookie } = await signIn(s);
  assert.equal(res.statusCode, 302);
  assert.equal(res.headers.location, '/');
  assert.ok(cookie);
  assert.ok(setCookies(res).some((c) => c.startsWith(`${SESSION_COOKIE}=${cookie}; Path=/; Max-Age=43200; HttpOnly; SameSite=Lax; Secure`)));
  const tokenCall = s.calls.find((c) => c.url.endsWith('/token'))!;
  const form = new URLSearchParams(tokenCall.body);
  assert.equal(form.get('grant_type'), 'authorization_code');
  assert.equal(form.get('client_secret'), 'client-secret');
  assert.ok(form.get('code_verifier'));
  // Only a hash of the cookie is kept, with the organizations where the person holds a DI Quality role.
  const [idHash, session] = [...s.sessions.sessions][0]!;
  assert.notEqual(idHash, cookie);
  assert.deepEqual(session!.roles, { acme: ['editor'], globex: ['viewer'] });

  const home = await s.app.inject({ url: '/', headers: { cookie: `${SESSION_COOKIE}=${cookie}` } });
  assert.equal(home.headers.location, '/o/acme');
  const page = await s.app.inject({ url: '/o/acme', headers: { cookie: `${SESSION_COOKIE}=${cookie}` } });
  assert.equal(page.statusCode, 200);
  assert.equal(page.headers['content-security-policy'], PAGE_CSP);
  assert.match(page.body, /<title>Projects · acme · DI Quality<\/title>/);
  assert.match(page.body, /class="dis-shell"/);
  assert.match(page.body, /data-state="empty"/);
  assert.match(page.body, /Ola Nowak/);
  assert.match(page.body, /dis-sidebar__user-role">Editor</);
  assert.match(page.body, /name="organization" value="globex"/, 'the other organization is in the switcher');
  assert.doesNotMatch(page.body, /initech/);
  assert.doesNotMatch(page.body, /<script|style=/);
  // The app switcher: DI Quality current, the others by their access and page.
  assert.match(page.body, /is-current" aria-current="page" data-app="di-quality"/);
  assert.match(page.body, /<a class="dis-swtile" data-app="di-decision" href="https:\/\/decision.example.test"/);
  assert.match(page.body, /data-app="di-release">.*no page here/);
  assert.match(page.body, /data-app="di-definition">.*no access/);
  assert.deepEqual(s.askedApps, [`acme ${session!.sub}`]);

  for (const org of ['initech', 'umbrella', 'constructor', '__proto__']) {
    const other: { statusCode: number } = await s.app.inject({ url: `/o/${org}`, headers: { cookie: `${SESSION_COOKIE}=${cookie}` } });
    assert.equal(other.statusCode, 404, org);
  }
});

test('the app switcher says when the list cannot be read', async () => {
  const s = setup({ apps: null });
  const { cookie } = await signIn(s);
  const page = await s.app.inject({ url: '/o/acme', headers: { cookie: `${SESSION_COOKIE}=${cookie}` } });
  assert.match(page.body, /cannot be shown right now/);
});

test('an agent, a service account and a person without a DI Quality role are refused', async () => {
  for (const accessToken of [
    agentToken({ organization: perOrg({ acme: ['admin'] }) }),
    serviceToken('di-channels', { resource_access: { [AUDIENCE]: { roles: ['viewer'] } } }),
    token({ organization: perOrg({ acme: [] }) }),
    token({ organization: perOrg({ acme: ['owner'] }) }),
    token(),
  ]) {
    const s = setup({ accessToken });
    const { res, cookie } = await signIn(s);
    assert.equal(res.statusCode, 403);
    assert.equal(cookie, undefined);
    assert.equal(s.sessions.sessions.size, 0);
  }
});

test('a sign-in that did not start here, has expired or fails at the identity service is refused', async () => {
  const s = setup();
  assert.equal((await s.app.inject({ url: '/callback?state=x&code=abc' })).statusCode, 400);
  const login = await s.app.inject({ url: '/login' });
  const state = new URL(login.headers.location as string).searchParams.get('state')!;
  assert.equal((await s.app.inject({ url: `/callback?state=${state}&code=abc`, headers: { cookie: 'dq_login=other' } })).statusCode, 400);
  assert.equal((await s.app.inject({ url: `/callback?state=${state}&code=abc`, headers: { cookie: `dq_login=${state}` } })).statusCode, 400, 'a state is used once');
  const failing = setup({ tokenStatus: 400 });
  const { res } = await signIn(failing);
  assert.equal(res.statusCode, 502);
  const forged = setup({ accessToken: token({ aud: 'other', azp: 'other' }) });
  assert.equal((await signIn(forged)).res.statusCode, 502);
});

test('sign-out needs this origin and the form token, then ends the session', async () => {
  const s = setup();
  const { cookie } = await signIn(s);
  const session = [...s.sessions.sessions.values()][0];
  const post = (headers: Record<string, string>, csrf: string) =>
    s.app.inject({ method: 'POST', url: '/logout', headers: { cookie: `${SESSION_COOKIE}=${cookie}`, 'content-type': 'application/x-www-form-urlencoded', ...headers }, payload: `csrf=${encodeURIComponent(csrf)}` });
  assert.equal((await post({ origin: 'https://evil.example' }, session!.csrf)).statusCode, 403);
  assert.equal((await post({}, session!.csrf)).statusCode, 403);
  assert.equal((await post({ origin: PUBLIC }, 'wrong')).statusCode, 403);
  assert.equal(s.sessions.sessions.size, 1);
  const out = await post({ origin: PUBLIC }, session!.csrf);
  assert.equal(out.statusCode, 303);
  assert.equal(out.headers.location, '/');
  assert.ok(setCookies(out).some((c) => c.startsWith(`${SESSION_COOKIE}=; Path=/; Max-Age=0`)));
  assert.equal(s.sessions.sessions.size, 0);
  assert.equal((await s.app.inject({ url: '/o/acme', headers: { cookie: `${SESSION_COOKIE}=${cookie}` } })).headers.location, '/');
});

test('the stylesheet, the fonts and the marks are served from here and cached for good', async () => {
  const { app } = setup();
  const css = await app.inject({ url: STYLESHEET });
  assert.equal(css.statusCode, 200);
  assert.match(css.headers['content-type'] as string, /^text\/css/);
  assert.match(css.headers['cache-control'] as string, /immutable/);
  assert.match(css.body, /\.dis-shell/);
  assert.match(css.body, /url\(\/assets\/inter-latin\.woff2\)/);
  assert.doesNotMatch(css.body, /https?:\/\//, 'no outside address');
  assert.equal((await app.inject({ url: '/assets/inter-latin.woff2' })).headers['content-type'], 'font/woff2');
  assert.equal((await app.inject({ url: '/assets/mark-di-quality.svg' })).headers['content-type'], 'image/svg+xml');
  assert.equal((await app.inject({ url: '/assets/..%2Fpackage.json' })).statusCode, 404);
  assert.equal((await app.inject({ url: '/assets/nothing.css' })).statusCode, 404);
});

test('the identity service out of reach is a refusal page, not an error', async () => {
  const app = buildApp({
    version: '0.1.0',
    verifier: createVerifier({ issuer: ISSUER, audience: AUDIENCE, fetchJwks: async () => JWKS }),
    checkDatabase: async () => {},
    web: { issuer: ISSUER, clientId: AUDIENCE, clientSecret: 's', publicUrl: PUBLIC, sessions: memorySessionStore(), store: memoryQualityStore(), retentionDays: 90, fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as typeof fetch },
  });
  const res = await app.inject({ url: '/login' });
  assert.equal(res.statusCode, 502);
  assert.match(res.body, /not reachable/);
});
