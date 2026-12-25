import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/config.ts';

const env = {
  DATABASE_URL: 'postgres://app:app@localhost:5432/app',
  OIDC_ISSUER: 'https://id.example.test/realms/suite/',
  OIDC_AUDIENCE: 'di-quality',
  OIDC_CLIENT_SECRET: 'client-secret',
  PUBLIC_URL: 'https://quality.example.test/',
};

test('reads the configuration and trims the issuer and the public address', () => {
  const c = loadConfig(env, '0.1.0');
  assert.equal(c.oidcIssuer, 'https://id.example.test/realms/suite');
  assert.equal(c.publicUrl, 'https://quality.example.test');
  assert.equal(c.oidcClientSecret, 'client-secret');
  assert.equal(c.port, 3000);
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.databaseSsl, true);
  assert.deepEqual(c.oidcAuthorizedParties, []);
  assert.deepEqual(loadConfig({ ...env, OIDC_SERVICE_CLIENTS: 'di-channels' }).oidcServiceClients, ['di-channels']);
  assert.deepEqual(loadConfig({ ...env, OIDC_AUTHORIZED_PARTIES: 'a, b' }).oidcAuthorizedParties, ['a', 'b']);
  assert.equal(loadConfig({ ...env, PUBLIC_URL: 'http://localhost:3400' }).publicUrl, 'http://localhost:3400');
});

test('names the variable that is missing or wrong', () => {
  assert.throws(() => loadConfig({ ...env, OIDC_AUDIENCE: '' }), (e: unknown) => e instanceof ConfigError && /OIDC_AUDIENCE/.test(e.message));
  assert.throws(() => loadConfig({ ...env, OIDC_CLIENT_SECRET: ' ' }), /OIDC_CLIENT_SECRET/);
  assert.throws(() => loadConfig({ ...env, PUBLIC_URL: undefined }), /PUBLIC_URL/);
  assert.throws(() => loadConfig({ ...env, OIDC_ISSUER: 'http://id.example.test/realms/suite' }), /https/);
  assert.doesNotThrow(() => loadConfig({ ...env, OIDC_ISSUER: 'http://localhost:8080/realms/suite' }));
  for (const bad of ['http://quality.example.test', 'https://quality.example.test/app', 'https://quality.example.test/?x=1', 'not a url', 'https://u:p@quality.example.test']) {
    assert.throws(() => loadConfig({ ...env, PUBLIC_URL: bad }), /PUBLIC_URL/, bad);
  }
  assert.throws(() => loadConfig({ ...env, PORT: 'x' }), /PORT/);
});

test("DEFINITION_URL is optional and must be DI Definition's https origin", () => {
  assert.equal(loadConfig(env).definitionUrl, null);
  assert.equal(loadConfig({ ...env, DEFINITION_URL: 'https://definition.example.test/' }).definitionUrl, 'https://definition.example.test');
  assert.equal(loadConfig({ ...env, DEFINITION_URL: 'http://localhost:4317' }).definitionUrl, 'http://localhost:4317');
  for (const bad of ['http://definition.example.test', 'https://definition.example.test/api', 'https://definition.example.test/?x=1', 'not a url', 'https://u:p@definition.example.test']) {
    assert.throws(() => loadConfig({ ...env, DEFINITION_URL: bad }), /DEFINITION_URL/, bad);
  }
});

test('QUALITY_TOKEN_KEY is optional and must be 32 bytes in base64; its value is never in an error', () => {
  assert.equal(loadConfig(env).tokenKey, null);
  const key = Buffer.alloc(32, 9).toString('base64');
  assert.deepEqual(loadConfig({ ...env, QUALITY_TOKEN_KEY: ` ${key} ` }).tokenKey, Buffer.alloc(32, 9));
  for (const bad of [Buffer.alloc(16, 9).toString('base64'), Buffer.alloc(33, 9).toString('base64'), 'not base64 at all!', `${key}%`]) {
    assert.throws(() => loadConfig({ ...env, QUALITY_TOKEN_KEY: bad }), (e: unknown) => e instanceof ConfigError && /QUALITY_TOKEN_KEY/.test(e.message) && !e.message.includes(bad), bad);
  }
});
