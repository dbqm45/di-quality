/**
 * Configuration from environment variables, read once at start. A missing required value stops the service with a
 * message that names the variable; values are never logged. The list with examples is in `.env.example`.
 */
export interface Config {
  port: number;
  host: string;
  /** Postgres connection string; TLS unless DATABASE_SSL=false (a local container). */
  databaseUrl: string;
  databaseSsl: boolean;
  /** Issuer of the suite identity service (Keycloak realm), e.g. https://id.example.com/realms/suite. */
  oidcIssuer: string;
  /** This service's client id in the identity service (di-quality); tokens must name it in `aud`. */
  oidcAudience: string;
  /** The secret of that confidential client: the browser sign-in and the app switcher's service token. */
  oidcClientSecret: string;
  /** Other clients whose person tokens are accepted (OIDC_AUTHORIZED_PARTIES, comma-separated). */
  oidcAuthorizedParties: string[];
  /** Suite applications whose service accounts may call this service (OIDC_SERVICE_CLIENTS, comma-separated). */
  oidcServiceClients: string[];
  /** The service's public address, e.g. https://quality.example.com; the identity service sends people back to /callback. */
  publicUrl: string;
  /** Days a run is kept (QUALITY_RETENTION_DAYS, 7–730, default 90); each project and environment's newest stays. */
  retentionDays: number;
  /**
   * DI Definition's address (DEFINITION_URL, optional), e.g. https://definition.example.com: a story's acceptance
   * criteria come from there. Unset, a story page shows the results from the tests' tags alone.
   */
  definitionUrl: string | null;
  /**
   * The model client for the organization's gateway (SUITE_MODEL_CLIENT_ID, default di-quality-model) and its secret
   * (SUITE_MODEL_CLIENT_SECRET, optional): DI Quality hands `qa --assist` a token of it for a gateway that trusts suite
   * tokens. Without the secret such a gateway gets no token and `qa` drafts without the model.
   */
  modelClientId: string;
  modelClientSecret: string | null;
  /**
   * The key that seals each organization's DI Definition criteria token in the database (QUALITY_TOKEN_KEY, optional,
   * 32 bytes in base64). Without it no organization can store a token and stories are read with the service account,
   * which DI Definition answers only for its suite organization.
   */
  tokenKey: Buffer | null;
  /** Version reported by GET /health. */
  version: string;
}

export class ConfigError extends Error {}

const required = (env: NodeJS.ProcessEnv, name: string): string => {
  const value = env[name]?.trim();
  if (!value) throw new ConfigError(`${name} is not set (see .env.example)`);
  return value;
};

const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//;
const list = (value: string | undefined) => (value ?? '').split(',').map((p) => p.trim()).filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env, version = '0.0.0'): Config {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new ConfigError('PORT must be a port number');
  const issuer = required(env, 'OIDC_ISSUER').replace(/\/+$/, '');
  if (!/^https:\/\//.test(issuer) && !LOCAL.test(`${issuer}/`)) {
    throw new ConfigError('OIDC_ISSUER must be an https:// address (http:// only for localhost)');
  }
  const publicUrl = required(env, 'PUBLIC_URL').replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(publicUrl);
  } catch {
    throw new ConfigError('PUBLIC_URL must be an address like https://quality.example.com');
  }
  if ((!/^https:\/\//.test(publicUrl) && !LOCAL.test(`${publicUrl}/`)) || parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username) {
    throw new ConfigError('PUBLIC_URL must be the https:// origin of the service, without a path (http:// only for localhost)');
  }
  const retentionDays = Number(env.QUALITY_RETENTION_DAYS?.trim() || 90);
  if (!Number.isInteger(retentionDays) || retentionDays < 7 || retentionDays > 730) {
    throw new ConfigError('QUALITY_RETENTION_DAYS must be a whole number of days from 7 to 730');
  }
  const definitionText = env.DEFINITION_URL?.trim();
  let definitionUrl: string | null = null;
  if (definitionText) {
    let d: URL;
    try {
      d = new URL(definitionText);
    } catch {
      throw new ConfigError('DEFINITION_URL must be an address like https://definition.example.com');
    }
    if ((!/^https:\/\//.test(definitionText) && !LOCAL.test(`${definitionText.replace(/\/+$/, '')}/`)) || d.pathname !== '/' || d.search || d.hash || d.username || d.password) {
      throw new ConfigError('DEFINITION_URL must be the https:// origin of DI Definition, without a path (http:// only for localhost)');
    }
    definitionUrl = d.origin;
  }
  const modelClientId = env.SUITE_MODEL_CLIENT_ID?.trim() || 'di-quality-model';
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(modelClientId)) throw new ConfigError('SUITE_MODEL_CLIENT_ID must be a suite client id');
  const keyText = env.QUALITY_TOKEN_KEY?.trim();
  const tokenKey = keyText ? Buffer.from(keyText, 'base64') : null;
  if (keyText && (tokenKey!.length !== 32 || !/^[A-Za-z0-9+/]+={0,2}$/.test(keyText))) {
    throw new ConfigError('QUALITY_TOKEN_KEY must be 32 bytes in base64 (openssl rand -base64 32)');
  }
  return {
    port,
    host: env.HOST?.trim() || '127.0.0.1',
    databaseUrl: required(env, 'DATABASE_URL'),
    databaseSsl: env.DATABASE_SSL !== 'false',
    oidcIssuer: issuer,
    oidcAudience: required(env, 'OIDC_AUDIENCE'),
    oidcClientSecret: required(env, 'OIDC_CLIENT_SECRET'),
    oidcAuthorizedParties: list(env.OIDC_AUTHORIZED_PARTIES),
    oidcServiceClients: list(env.OIDC_SERVICE_CLIENTS),
    publicUrl: parsed.origin,
    retentionDays,
    definitionUrl,
    modelClientId,
    modelClientSecret: env.SUITE_MODEL_CLIENT_SECRET?.trim() || null,
    tokenKey,
    version,
  };
}
