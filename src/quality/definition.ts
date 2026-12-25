import { SealError } from './sealed.ts';
import { SuiteServiceError, suiteServiceClient, type SuiteClientConfig } from '../suite-service.ts';

/**
 * A story's acceptance criteria from DI Definition (step Q4 of docs/plan-quality-service.pl.md in dbqm45/qa-platform):
 * `GET <DEFINITION_URL>/api/suite/criteria?organization=<alias>&workspace=<id>&key=<KEY>` with DI Quality's service
 * token (the role di-definition:items-reader comes from DI Identity's realm), or with the organization's own criteria
 * token when its admin stored one (`dit_…`, step 7 of docs/plan-wielodostepnosc.md): DI Definition answers the service
 * account only for its suite organization. The address is configuration, never from a request. An answer is checked field by field, kept 5 minutes (a failure 1 minute), and a failure never breaks a
 * page: the story page then shows the results from the tests' tags alone and says why.
 */

export interface DefinitionCriterion {
  id: string;
  text: string;
}

export interface DefinitionStory {
  key: string;
  type: string;
  title: string;
  /** The story's page in DI Definition, when it gave one. */
  url: string | null;
  criteria: DefinitionCriterion[];
}

export type StoryLookup =
  | { state: 'found'; story: DefinitionStory }
  /** DI Definition does not know the story in that organization and workspace (a 404). */
  | { state: 'unknown' }
  /** DI Definition could not be asked or refused DI Quality; `reason` is safe to log. */
  | { state: 'unavailable'; reason: string }
  /** DI Definition no longer takes the organization's own token (401) or refused it (403): an admin replaces it. */
  | { state: 'refused'; reason: string };

export interface DefinitionSource {
  /** Never throws. */
  story(organization: string, workspace: string, key: string): Promise<StoryLookup>;
  /** Drops what is kept of the organization's answers (its token was replaced or removed). */
  forget?(organization: string): void;
}

export const DEFINITION_CACHE_MS = 5 * 60_000;
export const DEFINITION_FAILURE_MS = 60_000;
const TIMEOUT_MS = 5000;
const MAX_BYTES = 256 * 1024;
const MAX_ENTRIES = 500;
const MAX_CRITERIA = 200;
export const DEFINITION_WORKSPACE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ORGANIZATION = /^[a-z0-9][a-z0-9-]{0,62}$/;
const KEY = /^[A-Z][A-Z0-9]+-[0-9]+$/;
const CRITERION_ID = /^AC-[0-9]{1,4}$/;
const PAGE_URL = /^(https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?|http:\/\/(localhost|127\.0\.0\.1)(:[0-9]{1,5})?)\/[^\s"<>]{0,500}$/;
const STORY_KEYS = ['criteria', 'key', 'organization', 'title', 'type', 'workspace'];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const bad = (what: string) => new SuiteServiceError(`DI Definition's answer: ${what} is not valid`);

/** The answer checked against what was asked; throws naming the first field that is wrong. */
export function parseStory(v: unknown, asked: { organization: string; workspace: string; key: string }): DefinitionStory {
  if (!isRecord(v)) throw bad('the body');
  const extra = Object.keys(v).filter((k) => k !== 'url' && !STORY_KEYS.includes(k));
  if (extra.length) throw bad('a field outside the criteria answer');
  if (v.organization !== asked.organization || v.workspace !== asked.workspace) throw bad('the organization or workspace');
  if (v.key !== asked.key) throw bad('key');
  if (typeof v.type !== 'string' || !/^[a-z_-]{1,30}$/.test(v.type)) throw bad('type');
  if (typeof v.title !== 'string' || !v.title.trim() || v.title.length > 500) throw bad('title');
  if (v.url !== undefined && (typeof v.url !== 'string' || !PAGE_URL.test(v.url))) throw bad('url');
  if (!Array.isArray(v.criteria) || v.criteria.length > MAX_CRITERIA) throw bad('criteria');
  const criteria = v.criteria.map((c: unknown, i) => {
    if (!isRecord(c) || typeof c.id !== 'string' || !CRITERION_ID.test(c.id)) throw bad(`criteria[${i}].id`);
    if (typeof c.text !== 'string' || c.text.length > 4000) throw bad(`criteria[${i}].text`);
    return { id: c.id, text: c.text };
  });
  if (new Set(criteria.map((c) => c.id)).size !== criteria.length) throw bad('criteria (an id twice)');
  return { key: v.key, type: v.type, title: v.title.trim(), url: typeof v.url === 'string' ? v.url : null, criteria };
}

export function definitionSource(
  config: SuiteClientConfig & { definitionUrl: string },
  options: {
    fetchImpl?: typeof fetch;
    now?: () => number;
    log?: (reason: string) => void;
    /** The organization's own criteria token, or null for the service account; may throw (a token that does not open). */
    organizationToken?: (organization: string) => Promise<string | null>;
  } = {},
): DefinitionSource {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const client = suiteServiceClient(config, { fetchImpl: options.fetchImpl, now, timeoutMs: TIMEOUT_MS, maxBytes: MAX_BYTES });
  const base = config.definitionUrl.replace(/\/+$/, '');
  const cache = new Map<string, { value: StoryLookup; until: number }>();

  const ask = async (asked: { organization: string; workspace: string; key: string }): Promise<StoryLookup> => {
    const url = `${base}/api/suite/criteria?${new URLSearchParams(asked)}`;
    const own = options.organizationToken ? await options.organizationToken(asked.organization) : null;
    if (own) {
      const res = await client.request(url, { headers: { authorization: `Bearer ${own}` } });
      if (res.status === 401) return { state: 'refused', reason: "DI Definition no longer takes the organization's criteria token (401)" };
      if (res.status === 403) return { state: 'refused', reason: "DI Definition refused the organization's criteria token (403): it must be a criteria token of this organization" };
      if (res.status === 404) return { state: 'unknown' };
      if (!res.ok) throw new SuiteServiceError(`DI Definition answered HTTP ${res.status}`);
      return { state: 'found', story: parseStory(res.json(), asked) };
    }
    const get = async () => client.request(url, { headers: { authorization: `Bearer ${await client.accessToken()}` } });
    let res = await get();
    // A token DI Definition no longer takes (the identity service restarted, a key rotated): one more try with a new one.
    if (res.status === 401) {
      client.dropToken();
      res = await get();
    }
    if (res.status === 404) return { state: 'unknown' };
    if (res.status === 403) throw new SuiteServiceError('DI Definition refused DI Quality (403): its service account needs di-definition:items-reader');
    if (!res.ok) throw new SuiteServiceError(`DI Definition answered HTTP ${res.status}`);
    return { state: 'found', story: parseStory(res.json(), asked) };
  };

  return {
    async story(organization, workspace, key) {
      if (!ORGANIZATION.test(organization) || !DEFINITION_WORKSPACE.test(workspace) || !KEY.test(key)) return { state: 'unknown' };
      const cacheKey = `${organization} ${workspace} ${key}`;
      const hit = cache.get(cacheKey);
      if (hit && now() < hit.until) return hit.value;
      let value: StoryLookup;
      let ttl = DEFINITION_CACHE_MS;
      try {
        value = await ask({ organization, workspace, key });
        if (value.state === 'refused') {
          ttl = DEFINITION_FAILURE_MS;
          log(value.reason);
        }
      } catch (err) {
        ttl = DEFINITION_FAILURE_MS;
        const reason = err instanceof SuiteServiceError || err instanceof SealError ? err.message : `${(err as Error)?.name ?? 'error'}: DI Definition is not reachable`;
        log(reason);
        value = { state: 'unavailable', reason };
      }
      if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
      cache.set(cacheKey, { value, until: now() + ttl });
      return value;
    },
    forget(organization) {
      for (const k of [...cache.keys()]) if (k.startsWith(`${organization} `)) cache.delete(k);
    },
  };
}
