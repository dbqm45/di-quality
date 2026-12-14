/**
 * The suite's app switcher (di-contract 0.38.0, `applications.schema.json`): the applications of one person in one
 * organization, from the suite's identity service, `GET <issuer origin>/api/suite/applications?organization=<alias>
 * &sub=<person>`, with this service's own token (client credentials of di-quality; the role
 * di-identity:applications-reader comes from DI Identity's realm). The identity API shares the issuer's host, so no
 * address comes from a request. A list is kept 5 minutes, a failure 1 minute; a failure is logged with its reason
 * (never a token or a value from the answer) and the page shows the switcher without applications. Same rules as DI
 * Release Control's `src/auth/suite-apps.ts`.
 */
import { SuiteServiceError, suiteServiceClient, type SuiteClientConfig } from '../suite-service.ts';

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

export type SuiteAppsConfig = SuiteClientConfig;

const TIMEOUT_MS = 3000;
const MAX_BYTES = 64 * 1024;
export const SUITE_APPS_CACHE_MS = 5 * 60_000;
export const SUITE_APPS_FAILURE_MS = 60_000;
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

class SuiteAppsError extends SuiteServiceError {}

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
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const applicationsUrl = `${new URL(config.issuer).origin}/api/suite/applications`;
  const cache = new Map<string, { value: SuiteAppsList | null; until: number }>();
  const client = suiteServiceClient(config, { fetchImpl: options.fetchImpl, now, timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES });
  const { request, accessToken } = client;

  const fetchList = async (organization: string, sub: string): Promise<SuiteAppsList | null> => {
    const url = `${applicationsUrl}?${new URLSearchParams({ organization, sub })}`;
    const ask = async () => request(url, { headers: { authorization: `Bearer ${await accessToken()}` } });
    let res = await ask();
    // A token the identity service no longer takes (restarted, key rotated): one more try with a new one.
    if (res.status === 401) {
      client.dropToken();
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
        log(err instanceof SuiteServiceError ? err.message : `${(err as Error)?.name ?? 'error'}: the identity service is not reachable`);
      }
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(key, { value, until: now() + ttl });
      return value;
    },
  };
}
