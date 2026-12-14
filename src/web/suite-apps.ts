/**
 * The suite's app switcher (di-contract 0.38.0, `applications.schema.json`): the applications of one person in one
 * organization, from the suite's identity service, `GET <issuer origin>/api/suite/applications?organization=<alias>
 * &sub=<person>`, with this service's own token (client credentials of di-quality; the role
 * di-identity:applications-reader comes from DI Identity's realm). The identity API shares the issuer's host, so no
 * address comes from a request. A list is kept 5 minutes, a failure 1 minute; a failure is logged with its reason
 * (never a token or a value from the answer) and the page shows the switcher without applications. Same rules as DI
 * Release Control's `src/auth/suite-apps.ts`.
 */

export interface SuiteApp {
  app: string;
  name: string;
  url: string | null;
  access: boolean;
}

export interface SuiteAppsList {
  organization: string;
  applications: SuiteApp[];
}

export interface SuiteAppsSource {
  /** The person's list in `organization`, or null (not a member, a bad value, or a failure). Never throws. */
  forPerson(organization: string, sub: string): Promise<SuiteAppsList | null>;
}

export interface SuiteAppsConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
}

const TIMEOUT_MS = 3000;
const MAX_BYTES = 64 * 1024;
export const SUITE_APPS_CACHE_MS = 5 * 60_000;
export const SUITE_APPS_FAILURE_MS = 60_000;
const DISCOVERY_MS = 60 * 60_000;
const TOKEN_MARGIN_MS = 30_000;
const MAX_ENTRIES = 500;
const SUB = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ORGANIZATION = /^[a-z0-9][a-z0-9-]{0,62}$/;
const APP_ID = /^[a-z][a-z0-9-]{1,40}$/;
const GENERATED_AT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/;
const APP_URL = /^(https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?)(\/[A-Za-z0-9._~/-]*)?$/;
/** The patterns of applications.schema.json (0.38.0); test/suite-apps.test.ts compares them with the pinned schema. */
export const CONTRACT_PATTERNS = { organization: ORGANIZATION, generated_at: GENERATED_AT, app: APP_ID, url: APP_URL };
const APP_KEYS = ['access', 'app', 'name', 'url'];
const LIST_KEYS = ['applications', 'generated_at', 'organization'];

class SuiteAppsError extends Error {}

/** Length in code points, as JSON Schema's maxLength counts it. */
const codePoints = (text: string) => Array.from(text).length;
const keysAre = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).sort().join() === keys.join();
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The answer checked against the contract's applications schema (0.38.0); throws naming the first broken rule. */
export function parseApplications(v: unknown): SuiteAppsList {
  if (!isRecord(v) || !keysAre(v, LIST_KEYS)) throw new SuiteAppsError('the applications list has other fields than the contract');
  if (typeof v.organization !== 'string' || !ORGANIZATION.test(v.organization)) throw new SuiteAppsError('organization breaks the contract');
  if (typeof v.generated_at !== 'string' || !GENERATED_AT.test(v.generated_at)) throw new SuiteAppsError('generated_at breaks the contract');
  if (!Array.isArray(v.applications) || v.applications.length > 30) throw new SuiteAppsError('applications is not a list of at most 30');
  const applications = v.applications.map((a: unknown, i): SuiteApp => {
    const bad = (what: string) => new SuiteAppsError(`applications[${i}].${what} breaks the contract`);
    if (!isRecord(a) || !keysAre(a, APP_KEYS)) throw new SuiteAppsError(`applications[${i}] has other fields than the contract`);
    if (typeof a.app !== 'string' || !APP_ID.test(a.app)) throw bad('app');
    if (typeof a.name !== 'string' || a.name.length < 1 || codePoints(a.name) > 60) throw bad('name');
    if (a.url !== null && (typeof a.url !== 'string' || codePoints(a.url) > 300 || !APP_URL.test(a.url))) throw bad('url');
    if (typeof a.access !== 'boolean') throw bad('access');
    return { app: a.app, name: a.name, url: a.url as string | null, access: a.access };
  });
  return { organization: v.organization, applications };
}

export function suiteApps(config: SuiteAppsConfig, options: { fetchImpl?: typeof fetch; now?: () => number; log?: (reason: string) => void } = {}): SuiteAppsSource {
  const http = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const applicationsUrl = `${new URL(config.issuer).origin}/api/suite/applications`;
  const cache = new Map<string, { value: SuiteAppsList | null; until: number }>();
  let discovery: { tokenEndpoint: string; at: number } | undefined;
  let token: { value: string; until: number } | undefined;

  const request = async (url: string, init: RequestInit = {}) => {
    const res = await http(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { accept: 'application/json', ...(init.headers as Record<string, string>) },
    });
    const text = await res.text();
    if (Buffer.byteLength(text) > MAX_BYTES) throw new SuiteAppsError(`${new URL(url).pathname} answered more than ${MAX_BYTES} bytes`);
    const json = () => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new SuiteAppsError(`${new URL(url).pathname} answered something other than JSON`);
      }
    };
    return { status: res.status, ok: res.ok, json };
  };

  const tokenEndpoint = async (): Promise<string> => {
    if (discovery && now() - discovery.at < DISCOVERY_MS) return discovery.tokenEndpoint;
    const res = await request(`${config.issuer}/.well-known/openid-configuration`);
    if (!res.ok) throw new SuiteAppsError(`the identity service's metadata answered HTTP ${res.status}`);
    const meta = res.json();
    if (!isRecord(meta) || meta.issuer !== config.issuer) throw new SuiteAppsError('the identity service names another issuer');
    if (typeof meta.token_endpoint !== 'string' || !meta.token_endpoint.startsWith(`${new URL(config.issuer).origin}/`)) {
      throw new SuiteAppsError('the identity service gave no token endpoint of its own');
    }
    discovery = { tokenEndpoint: meta.token_endpoint, at: now() };
    return meta.token_endpoint;
  };

  const accessToken = async (): Promise<string> => {
    if (token && now() < token.until) return token.value;
    const res = await request(await tokenEndpoint(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: config.clientId, client_secret: config.clientSecret }).toString(),
    });
    if (!res.ok) throw new SuiteAppsError(`the token endpoint answered HTTP ${res.status}`);
    const body = res.json();
    if (!isRecord(body) || typeof body.access_token !== 'string' || !body.access_token) throw new SuiteAppsError('the token endpoint sent no access token');
    const seconds = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 60;
    token = { value: body.access_token, until: now() + Math.max(0, seconds * 1000 - TOKEN_MARGIN_MS) };
    return token.value;
  };

  const fetchList = async (organization: string, sub: string): Promise<SuiteAppsList | null> => {
    const url = `${applicationsUrl}?${new URLSearchParams({ organization, sub })}`;
    const ask = async () => request(url, { headers: { authorization: `Bearer ${await accessToken()}` } });
    let res = await ask();
    // A token the identity service no longer takes (restarted, key rotated): one more try with a new one.
    if (res.status === 401) {
      token = undefined;
      res = await ask();
    }
    if (res.status === 404) return null; // not a member of that organization
    if (!res.ok) throw new SuiteAppsError(`the applications list answered HTTP ${res.status}`);
    const list = parseApplications(res.json());
    if (list.organization !== organization) throw new SuiteAppsError('the applications list is for another organization');
    return list;
  };

  return {
    async forPerson(organization, sub) {
      if (!ORGANIZATION.test(organization) || !SUB.test(sub)) return null;
      const key = `${organization} ${sub}`;
      const hit = cache.get(key);
      if (hit && now() < hit.until) return hit.value;
      let value: SuiteAppsList | null = null;
      let ttl = SUITE_APPS_CACHE_MS;
      try {
        value = await fetchList(organization, sub);
      } catch (err) {
        ttl = SUITE_APPS_FAILURE_MS;
        log(err instanceof SuiteAppsError ? err.message : `${(err as Error)?.name ?? 'error'}: the identity service is not reachable`);
      }
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(key, { value, until: now() + ttl });
      return value;
    },
  };
}
