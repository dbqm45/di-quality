import { readFileSync } from 'node:fs';
import { buildApp } from './app.ts';
import { createVerifier, discoveryJwks } from './auth/oidc.ts';
import { loadConfig } from './config.ts';
import { createPool } from './db/pool.ts';
import { runMigrations } from './db/migrate.ts';
import { DAY_MS, runRetentionLocked } from './quality/retention.ts';
import { postgresQualityStore } from './quality/store.ts';
import { postgresSessionStore } from './web/sessions.ts';
import { suiteApps } from './web/suite-apps.ts';
import { definitionSource } from './quality/definition.ts';
import { open } from './quality/sealed.ts';
import { modelSource } from './quality/model-gateway.ts';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const config = loadConfig(process.env, version);
const pool = createPool(config);
await runMigrations(pool);
const store = postgresQualityStore(pool);

const app = buildApp({
  version,
  verifier: createVerifier({
    issuer: config.oidcIssuer,
    audience: config.oidcAudience,
    authorizedParties: config.oidcAuthorizedParties,
    serviceClients: config.oidcServiceClients,
    fetchJwks: discoveryJwks(config.oidcIssuer),
  }),
  checkDatabase: async () => {
    await pool.query('SELECT 1');
  },
  web: {
    issuer: config.oidcIssuer,
    clientId: config.oidcAudience,
    clientSecret: config.oidcClientSecret,
    publicUrl: config.publicUrl,
    sessions: postgresSessionStore(pool),
    store,
    retentionDays: config.retentionDays,
    suiteApps: suiteApps(
      { issuer: config.oidcIssuer, clientId: config.oidcAudience, clientSecret: config.oidcClientSecret },
      { log: (reason) => app.log.warn({ reason }, 'the suite app switcher could not read the applications list') },
    ),
    definition: config.definitionUrl
      ? definitionSource(
        { issuer: config.oidcIssuer, clientId: config.oidcAudience, clientSecret: config.oidcClientSecret, definitionUrl: config.definitionUrl },
        {
          log: (reason) => app.log.warn({ reason }, "a story's criteria could not be read from DI Definition"),
          organizationToken: async (organization) => {
            const stored = config.tokenKey ? await store.definitionToken(organization) : null;
            return stored ? open(config.tokenKey!, organization, stored.sealed) : null;
          },
        },
      )
      : undefined,
    tokenKey: config.tokenKey,
  },
  api: { store, publicUrl: config.publicUrl },
  model: {
    store,
    source: modelSource(
      { issuer: config.oidcIssuer, clientId: config.oidcAudience, clientSecret: config.oidcClientSecret, modelClientId: config.modelClientId, modelClientSecret: config.modelClientSecret },
      { log: (reason) => app.log.warn({ reason }, "the organization's model connection could not be read") },
    ),
  },
  logger: true,
});

// Retention once a day, the first a minute after start; a failure is logged and the next day tries again.
const retention = async () => {
  try {
    const removed = await runRetentionLocked(pool, store, config.retentionDays, new Date());
    if (removed !== null) app.log.info({ removed, days: config.retentionDays }, 'retention ran');
  } catch (err) {
    app.log.error({ err }, 'retention failed');
  }
};
const timers = [setTimeout(() => void retention(), 60_000), setInterval(() => void retention(), DAY_MS)];

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    for (const t of timers) clearTimeout(t);
    void app.close().then(() => pool.end());
  });
}

await app.listen({ port: config.port, host: config.host });
