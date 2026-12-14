import { readFileSync } from 'node:fs';
import { buildApp } from './app.ts';
import { createVerifier, discoveryJwks } from './auth/oidc.ts';
import { loadConfig } from './config.ts';
import { createPool } from './db/pool.ts';
import { runMigrations } from './db/migrate.ts';
import { postgresSessionStore } from './web/sessions.ts';
import { suiteApps } from './web/suite-apps.ts';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
const config = loadConfig(process.env, version);
const pool = createPool(config);
await runMigrations(pool);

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
    suiteApps: suiteApps(
      { issuer: config.oidcIssuer, clientId: config.oidcAudience, clientSecret: config.oidcClientSecret },
      { log: (reason) => app.log.warn({ reason }, 'the suite app switcher could not read the applications list') },
    ),
  },
  logger: true,
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().then(() => pool.end());
  });
}

await app.listen({ port: config.port, host: config.host });
