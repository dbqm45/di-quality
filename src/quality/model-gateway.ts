import { SuiteServiceError, suiteServiceClient, type SuiteClientConfig, type SuiteServiceClient } from '../suite-service.ts';

/**
 * The organization's model for `qa scenario draft --assist` (AN14, di-contract 0.40.1 `model-connection`, decision DS5).
 * `qa` runs on a person's computer or in CI and has no secret of its own, so DI Quality does two things for it:
 * - reads the organization's connection from DI Identity, `GET <issuer origin>/api/suite/model-connection?organization=`,
 *   with its own service token (the role di-identity:model-connection-reader comes from DI Identity's realm). The answer
 *   holds an address, how to authenticate and the chosen models, never a key. It is checked field by field and kept
 *   5 minutes (a failure 1 minute);
 * - for a gateway that trusts suite tokens (`auth: suite_token`), hands out a token of its model client
 *   `di-quality-model`: no role, so it is good at the gateway and nowhere in the suite. It is asked for the
 *   organization the request is for, with `scope=model-gateway-<alias>`, so its audience is that organization's
 *   `di-model-gateway:<alias>` (plus the shared `di-model-gateway` until step 8f of DI Identity's
 *   `docs/plan-model-wielu-firm.md`), and kept apart per organization: one company's gateway cannot use it at
 *   another's. An organization without that scope gets no token. A token is handed out with at least
 *   GATEWAY_TOKEN_MIN_MS left.
 * The story never passes through DI Quality: `qa` sends it to the gateway itself. Nothing here logs a token or a value
 * from an answer; an error names the step.
 */

export interface ModelConnection {
  organization: string;
  base_url: string;
  auth: 'suite_token' | 'app_key';
  /** The protocol DI Identity detected when it listed the gateway's models; null when it never could. */
  protocol: 'openai' | 'anthropic' | null;
  default_model: string | null;
  fast_model: string | null;
}

export type ConnectionLookup =
  | { state: 'set'; connection: ModelConnection }
  /** The organization set no model connection (DI Identity answered 404): `qa` uses its own settings. */
  | { state: 'none' }
  /** DI Identity could not be asked or refused DI Quality; `reason` is safe to log and to show. */
  | { state: 'unavailable'; reason: string };

export interface GatewayToken {
  access_token: string;
  /** Seconds the token is still valid. */
  expires_in: number;
}

export interface ModelSource {
  /** Never throws. */
  connection(organization: string): Promise<ConnectionLookup>;
  /**
   * A token of the model client for the gateway of `organization` (an alias the caller already checked); null without
   * the client's secret. Throws SuiteServiceError, also when the organization has no gateway scope.
   */
  gatewayToken(organization: string): Promise<GatewayToken | null>;
}

export const MODEL_PATH = '/api/suite/model-connection';
export const MODEL_CACHE_MS = 5 * 60_000;
export const MODEL_FAILURE_MS = 60_000;
/** A handed-out gateway token is valid at least this long (Keycloak gives them 300 s; `qa` sends one request). */
export const GATEWAY_TOKEN_MIN_MS = 150_000;
const TIMEOUT_MS = 5000;
const MAX_BYTES = 64 * 1024;
const MAX_ENTRIES = 200;
const ORGANIZATION = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The contract's patterns (model-connection.schema.json, 0.40.1). */
const BASE_URL = /^(?!.*\/v1$)(https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?)(\/[A-Za-z0-9._~-]+)*$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;
const isModel = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 200 && MODEL.test(v);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** DI Identity's answer checked for the fields `qa` uses; throws naming the first one that is wrong. */
export function parseConnection(v: unknown, organization: string): ModelConnection {
  const bad = (what: string) => new SuiteServiceError(`the model connection's ${what} breaks the contract`);
  if (!isRecord(v)) throw bad('shape');
  if (v.organization !== organization) throw new SuiteServiceError('the model connection is for another organization');
  if (typeof v.base_url !== 'string' || v.base_url.length > 300 || !BASE_URL.test(v.base_url)) throw bad('base_url');
  if (v.auth !== 'suite_token' && v.auth !== 'app_key') throw bad('auth');
  if (v.protocol !== null && v.protocol !== 'openai' && v.protocol !== 'anthropic') throw bad('protocol');
  if (v.default_model !== null && !isModel(v.default_model)) throw bad('default_model');
  if (v.fast_model !== null && v.fast_model !== undefined && !isModel(v.fast_model)) throw bad('fast_model');
  return {
    organization,
    base_url: v.base_url,
    auth: v.auth,
    protocol: v.protocol,
    default_model: v.default_model,
    fast_model: typeof v.fast_model === 'string' ? v.fast_model : null,
  };
}

export function modelSource(
  config: SuiteClientConfig & { modelClientId: string; modelClientSecret: string | null },
  options: { fetchImpl?: typeof fetch; now?: () => number; log?: (reason: string) => void } = {},
): ModelSource {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const service = suiteServiceClient(config, { fetchImpl: options.fetchImpl, now, timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES });
  const modelSecret = config.modelClientSecret;
  /** The model client of each organization, each asking for its own organization's gateway scope. */
  const models = new Map<string, SuiteServiceClient>();
  const modelOf = (organization: string): SuiteServiceClient | null => {
    if (!modelSecret) return null;
    let client = models.get(organization);
    if (!client) {
      if (models.size >= MAX_ENTRIES) models.delete(models.keys().next().value!);
      client = suiteServiceClient(
        { issuer: config.issuer, clientId: config.modelClientId, clientSecret: modelSecret, scope: `model-gateway-${organization}` },
        { fetchImpl: options.fetchImpl, now, timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES, tokenMarginMs: GATEWAY_TOKEN_MIN_MS },
      );
      models.set(organization, client);
    }
    return client;
  };
  const base = `${new URL(config.issuer).origin}${MODEL_PATH}`;
  const cache = new Map<string, { value: ConnectionLookup; until: number }>();

  const ask = async (organization: string): Promise<ConnectionLookup> => {
    const url = `${base}?${new URLSearchParams({ organization })}`;
    const get = async () => service.request(url, { headers: { authorization: `Bearer ${await service.accessToken()}` } });
    let res = await get();
    if (res.status === 401) {
      service.dropToken();
      res = await get();
    }
    if (res.status === 404) {
      const body = res.json();
      if (isRecord(body) && typeof body.error === 'string') return { state: 'none' };
      throw new SuiteServiceError('DI Identity has no model connection route (an older version)');
    }
    if (res.status === 401 || res.status === 403) {
      throw new SuiteServiceError(`DI Identity refused DI Quality (HTTP ${res.status}): its service account needs the role di-identity:model-connection-reader`);
    }
    if (!res.ok) throw new SuiteServiceError(`DI Identity answered HTTP ${res.status}`);
    return { state: 'set', connection: parseConnection(res.json(), organization) };
  };

  return {
    async connection(organization) {
      if (!ORGANIZATION.test(organization)) return { state: 'unavailable', reason: 'not an organization alias' };
      const kept = cache.get(organization);
      if (kept && now() < kept.until) return kept.value;
      let value: ConnectionLookup;
      let ttl = MODEL_CACHE_MS;
      try {
        value = await ask(organization);
      } catch (err) {
        const reason = err instanceof SuiteServiceError ? err.message : err instanceof Error && err.name === 'TimeoutError' ? 'DI Identity did not answer in time' : 'DI Identity could not be reached';
        log(`model connection: ${reason}`);
        value = { state: 'unavailable', reason };
        ttl = MODEL_FAILURE_MS;
      }
      cache.delete(organization);
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(organization, { value, until: now() + ttl });
      return value;
    },
    async gatewayToken(organization) {
      if (!ORGANIZATION.test(organization)) throw new SuiteServiceError('not an organization alias');
      const model = modelOf(organization);
      if (!model) return null;
      const t = await model.token();
      return { access_token: t.value, expires_in: Math.max(0, Math.floor((t.expiresAt - now()) / 1000)) };
    },
  };
}
