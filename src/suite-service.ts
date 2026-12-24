/**
 * Calls to other suite services with DI Quality's own service token: client credentials of the confidential client
 * `di-quality` at the suite's identity service (the roles it carries come from DI Identity's realm). The token
 * endpoint comes from the issuer's metadata and must be on the issuer's host; a token is kept until shortly before it
 * expires. Answers are read with a time limit and a size limit, never follow a redirect, and an error names what went
 * wrong without a token or a value from the answer. Used by the app switcher (src/web/suite-apps.ts) and by the stories'
 * criteria from DI Definition (src/quality/definition.ts).
 */

export interface SuiteClientConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /**
   * A client scope asked with the token (the model client's `model-gateway-<alias>`, DI Identity's step 8a). The
   * identity service answers `invalid_scope` for one it does not have: a SuiteServiceError saying so, and no token.
   */
  scope?: string;
}

/** A failure whose message is safe to log: it names the step, never a token or a value from an answer. */
export class SuiteServiceError extends Error {}

export interface SuiteAnswer {
  status: number;
  ok: boolean;
  /** The body as JSON; throws SuiteServiceError when it is not JSON. */
  json(): unknown;
}

export interface SuiteServiceClient {
  /** A GET or POST with a time and size limit, no redirects, `accept: application/json`. */
  request(url: string, init?: RequestInit): Promise<SuiteAnswer>;
  /** This service's access token, from the cache or a new one. */
  accessToken(): Promise<string>;
  /** The same token with when it stops being valid (ms since the epoch), for a caller that hands it on. */
  token(): Promise<{ value: string; expiresAt: number }>;
  /** Forgets the cached token (the other service no longer takes it). */
  dropToken(): void;
}

const DISCOVERY_MS = 60 * 60_000;
const TOKEN_MARGIN_MS = 30_000;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** The OAuth `error` code of a refusal, never its description. */
const oauthError = (res: SuiteAnswer): string | undefined => {
  try {
    const body = res.json();
    return isRecord(body) && typeof body.error === 'string' ? body.error : undefined;
  } catch {
    return undefined;
  }
};

export function suiteServiceClient(
  config: SuiteClientConfig,
  options: { fetchImpl?: typeof fetch; now?: () => number; timeoutMs?: number; maxBytes?: number; tokenMarginMs?: number } = {},
): SuiteServiceClient {
  const http = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 3000;
  const maxBytes = options.maxBytes ?? 64 * 1024;
  let discovery: { tokenEndpoint: string; at: number } | undefined;
  const margin = options.tokenMarginMs ?? TOKEN_MARGIN_MS;
  let token: { value: string; until: number; expiresAt: number } | undefined;

  const request = async (url: string, init: RequestInit = {}): Promise<SuiteAnswer> => {
    const res = await http(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json', ...(init.headers as Record<string, string>) },
    });
    const text = await res.text();
    if (Buffer.byteLength(text) > maxBytes) throw new SuiteServiceError(`${new URL(url).pathname} answered more than ${maxBytes} bytes`);
    const json = () => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new SuiteServiceError(`${new URL(url).pathname} answered something other than JSON`);
      }
    };
    return { status: res.status, ok: res.ok, json };
  };

  const tokenEndpoint = async (): Promise<string> => {
    if (discovery && now() - discovery.at < DISCOVERY_MS) return discovery.tokenEndpoint;
    const res = await request(`${config.issuer}/.well-known/openid-configuration`);
    if (!res.ok) throw new SuiteServiceError(`the identity service's metadata answered HTTP ${res.status}`);
    const meta = res.json();
    if (!isRecord(meta) || meta.issuer !== config.issuer) throw new SuiteServiceError('the identity service names another issuer');
    if (typeof meta.token_endpoint !== 'string' || !meta.token_endpoint.startsWith(`${new URL(config.issuer).origin}/`)) {
      throw new SuiteServiceError('the identity service gave no token endpoint of its own');
    }
    discovery = { tokenEndpoint: meta.token_endpoint, at: now() };
    return meta.token_endpoint;
  };

  const fresh = async (): Promise<{ value: string; expiresAt: number }> => {
    if (token && now() < token.until) return token;
    const res = await request(await tokenEndpoint(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.clientSecret, ...(config.scope && { scope: config.scope }) }).toString(),
    });
    if (!res.ok) {
      if (config.scope && res.status === 400 && oauthError(res) === 'invalid_scope') throw new SuiteServiceError(`the identity service has no scope ${config.scope}`);
      throw new SuiteServiceError(`the token endpoint answered HTTP ${res.status}`);
    }
    const body = res.json();
    if (!isRecord(body) || typeof body.access_token !== 'string' || !body.access_token) throw new SuiteServiceError('the token endpoint sent no access token');
    const seconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 60;
    const expiresAt = now() + seconds * 1000;
    token = { value: body.access_token, until: expiresAt - Math.min(margin, seconds * 1000), expiresAt };
    return token;
  };

  return {
    request,
    accessToken: async () => (await fresh()).value,
    token: async () => {
      const t = await fresh();
      return { value: t.value, expiresAt: t.expiresAt };
    },
    dropToken: () => {
      token = undefined;
    },
  };
}
