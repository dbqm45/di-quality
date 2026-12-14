import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildApp, requireHuman, requireIdentity, requireRole, requireRoleIn, requireService } from '../src/app.ts';
import { createVerifier } from '../src/auth/oidc.ts';
import { AUDIENCE, ISSUER, JWKS, agentToken, serviceToken, token } from './helpers.ts';

const setup = (over: { database?: () => Promise<void> } = {}) => {
  const verifier = createVerifier({ issuer: ISSUER, audience: AUDIENCE, serviceClients: ['di-channels'], fetchJwks: async () => JWKS });
  const app = buildApp({
    version: '1.2.3',
    verifier,
    checkDatabase: over.database ?? (async () => {}),
  });
  return { app, verifier };
};

test('GET /health reports the version and the database', async () => {
  const { app } = setup();
  const res = await app.inject({ url: '/health' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.json(), { status: 'ok', version: '1.2.3', database: 'ok' });
  const down = setup({ database: async () => { throw new Error('no db'); } });
  const bad = await down.app.inject({ url: '/health' });
  assert.equal(bad.statusCode, 503);
  assert.equal(bad.json().database, 'unavailable');
});

test('GET /api/me needs a suite token', async () => {
  const { app } = setup();
  assert.equal((await app.inject({ url: '/api/me' })).statusCode, 401);
  const bad = await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${token({ aud: 'other' })}` } });
  assert.equal(bad.statusCode, 401);
  assert.match(bad.json().error, /another audience/);
  const ok = await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${token()}` } });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().name, 'Ola Nowak');
  assert.deepEqual(ok.json().roles, ['editor']);
});

test('requireRole lets in only the named roles', async () => {
  const { app, verifier } = setup();
  app.get('/api/admin', { preHandler: [requireIdentity(verifier), requireRole('admin')] }, async () => ({ ok: true }));
  app.get('/api/edit', { preHandler: [requireIdentity(verifier), requireRole('editor', 'admin')] }, async () => ({ ok: true }));
  const auth = { authorization: `Bearer ${token()}` };
  assert.equal((await app.inject({ url: '/api/admin', headers: auth })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/edit', headers: auth })).statusCode, 200);
});

test('requireRoleIn checks the roles in the organization of the request, never another one', async () => {
  const { app, verifier } = setup();
  app.get('/api/o/:org/edit', { preHandler: [requireIdentity(verifier), requireRoleIn((r) => (r.params as { org: string }).org, 'editor')] }, async () => ({ ok: true }));
  const twoOrgs = token({ organization: { acme: { resource_access: { [AUDIENCE]: { roles: ['editor'] } } }, globex: { resource_access: { [AUDIENCE]: { roles: ['viewer'] } } } } });
  const as = (t: string, org: string) => app.inject({ url: `/api/o/${org}/edit`, headers: { authorization: `Bearer ${t}` } });
  assert.equal((await as(twoOrgs, 'acme')).statusCode, 200);
  assert.equal((await as(twoOrgs, 'globex')).statusCode, 403, 'an editor of acme is a viewer in globex');
  assert.equal((await as(twoOrgs, 'initech')).statusCode, 403);
  assert.equal((await as(token(), 'acme')).statusCode, 403, 'realm-wide roles never count in an organization (step 6)');
});

test('requireHuman refuses an agent whatever its roles', async () => {
  const { app, verifier } = setup();
  app.post('/api/approve', { preHandler: [requireIdentity(verifier), requireHuman()] }, async () => ({ ok: true }));
  const asAgent = await app.inject({ method: 'POST', url: '/api/approve', headers: { authorization: `Bearer ${agentToken({ resource_access: { [AUDIENCE]: { roles: ['admin'] } } })}` } });
  assert.equal(asAgent.statusCode, 403);
  const asPerson = await app.inject({ method: 'POST', url: '/api/approve', headers: { authorization: `Bearer ${token()}` } });
  assert.equal(asPerson.statusCode, 200);
});

test('requireService lets in only service accounts of suite applications', async () => {
  const { app, verifier } = setup();
  app.get('/api/internal', { preHandler: [requireIdentity(verifier), requireService()] }, async () => ({ ok: true }));
  assert.equal((await app.inject({ url: '/api/internal', headers: { authorization: `Bearer ${serviceToken()}` } })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/internal', headers: { authorization: `Bearer ${token()}` } })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/internal', headers: { authorization: `Bearer ${agentToken()}` } })).statusCode, 403);
});
