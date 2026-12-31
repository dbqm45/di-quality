import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { TokenError, rolesIn, type Verifier } from '../auth/oidc.ts';
import { WEB_ASSETS } from './assets.ts';
import { ConflictError, type QualityStore, type RunFileName } from '../quality/store.ts';
import { DEFAULT_TOKEN_DAYS, IDENTIFIER, KEY, MAX_TOKEN_LABEL, STABLE_ID, TOKEN_DAYS, newUploadToken, projectProblem, runDetails } from '../quality/model.ts';
import { DEFINITION_WORKSPACE, type DefinitionSource } from '../quality/definition.ts';
import { storyCoverage } from '../quality/coverage.ts';
import { seal } from '../quality/sealed.ts';
import { DEFINITION_TOKEN, ROLES, RUNS_PER_PAGE, STORIES_SHOWN, canEdit, page, projectBody, projectsBody, refusal, runBody, signInPage, storyBody, switchPage, testCaseBody, trustBody, type RunsList } from './pages.ts';
import { MAX_IGNORE_REASON, PROPOSAL_KINDS, flakyCases, proposalSubject, slowestNeverFailed, trustFigures, wasteProposals, windowStart, type ProposalKind } from '../quality/trust.ts';
import { currentOrg, type Session, type SessionStore } from './sessions.ts';
import type { SuiteAppsSource } from './suite-apps.ts';

/**
 * DI Quality in a browser (step Q1 of docs/plan-quality-service.pl.md in dbqm45/qa-platform): sign-in through the
 * suite (its own confidential client `di-quality`, code flow with PKCE, no e-mail scope: DI3), the access token checked
 * by the template's verifier, only a person (never an agent or a service account), and only the organizations where the
 * token gives one of DI Quality's roles. Sessions live in the store (only a SHA-256 of the cookie value); sign-out needs
 * the session's form token and this origin. Same pattern as DI Identity's admin console.
 */
export const SESSION_COOKIE = 'dq_session';
export const LOGIN_COOKIE = 'dq_login';
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const LOGIN_TTL_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 5000;
const DISCOVERY_MS = 60 * 60 * 1000;
const MAX_PENDING = 1000;
/** The contract's organization alias (applications.schema.json). */
const ORG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export interface WebInput {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The service's public origin; the identity service sends people back to <origin>/callback. */
  publicUrl: string;
  /** Checks access tokens issued to `clientId`. */
  verifier: Verifier;
  sessions: SessionStore;
  /** Projects, upload tokens and runs. */
  store: QualityStore;
  /** Days a run is kept (shown on a project's page). */
  retentionDays: number;
  /** The suite's app switcher; without it the menu shows DI Quality alone. */
  suiteApps?: SuiteAppsSource;
  /** A story's acceptance criteria from DI Definition; without it a story page shows the tags' results alone. */
  definition?: DefinitionSource;
  /** QUALITY_TOKEN_KEY: seals each organization's DI Definition criteria token; without it none can be stored. */
  tokenKey?: Buffer | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const random = () => randomBytes(32).toString('base64url');
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function cookie(request: FastifyRequest, name: string): string {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      try {
        return decodeURIComponent(v.join('='));
      } catch {
        return '';
      }
    }
  }
  return '';
}

/**
 * The run's report.html is served as it came from CI, so it is not trusted: no script, no request anywhere (its own
 * inline styles, data: images and fonts only) and `sandbox`, which also takes its origin away, so even a changed file
 * cannot read the session or call the service. It may not be framed.
 */
export const REPORT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox";
const MAX_RUN_PAGE = 1000;

export const PAGE_CSP = "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

export function webRoutes(app: FastifyInstance, input: WebInput): void {
  const now = input.now ?? Date.now;
  const fetchImpl = input.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const origin = new URL(input.publicUrl).origin;
  const secure = origin.startsWith('https://') ? '; Secure' : '';
  const redirectUri = `${origin}/callback`;
  const pending = new Map<string, { verifier: string; expires: number }>();
  let discovery: { authorization_endpoint: string; token_endpoint: string; at: number } | null = null;

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  const discover = async () => {
    if (discovery && now() - discovery.at < DISCOVERY_MS) return discovery;
    const res = await fetchImpl(`${input.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error' });
    const meta = (await res.json()) as Record<string, unknown>;
    const issuerOrigin = new URL(input.issuer).origin;
    const own = (v: unknown): v is string => typeof v === 'string' && v.startsWith(`${issuerOrigin}/`);
    if (!res.ok || meta.issuer !== input.issuer || !own(meta.authorization_endpoint) || !own(meta.token_endpoint)) {
      throw new Error('the identity service metadata does not match the issuer');
    }
    discovery = { authorization_endpoint: meta.authorization_endpoint, token_endpoint: meta.token_endpoint, at: now() };
    return discovery;
  };

  const html = (reply: FastifyReply, status: number, body: string) =>
    reply
      .code(status)
      .header('content-type', 'text/html; charset=utf-8')
      .header('content-security-policy', PAGE_CSP)
      .header('x-content-type-options', 'nosniff')
      .header('referrer-policy', 'same-origin')
      .header('cache-control', 'no-store')
      .send(body);

  const sessionOf = async (request: FastifyRequest): Promise<{ idHash: string; session: Session } | null> => {
    const id = cookie(request, SESSION_COOKIE);
    if (!id) return null;
    const idHash = sha256(id);
    const session = await input.sessions.get(idHash, new Date(now()));
    return session ? { idHash, session } : null;
  };

  /** Every form: sent from this origin, with the session's form token. The reason it is refused, or null. */
  const formProblem = (request: FastifyRequest, session: Session): string | null => {
    const from = request.headers.origin ?? request.headers.referer ?? '';
    let fromOrigin = '';
    try {
      fromOrigin = new URL(from).origin;
    } catch {
      // no usable origin: refused below
    }
    if (fromOrigin !== origin) return 'This form did not come from DI Quality.';
    const csrf = String((request.body as Record<string, unknown> | undefined)?.csrf ?? '');
    return same(csrf, session.csrf) ? null : 'The form expired. Open the page again.';
  };

  const field = (request: FastifyRequest, name: string) => {
    const v = (request.body as Record<string, unknown> | undefined)?.[name];
    return typeof v === 'string' ? v : '';
  };

  // --- sign-in ---

  app.get('/', async (request, reply) => {
    const found = await sessionOf(request);
    if (!found) return html(reply, 200, signInPage());
    const org = currentOrg(found.session);
    return org ? reply.redirect(`/o/${org}`) : html(reply, 403, refusal('You hold no role in DI Quality in any organization.'));
  });

  app.get('/login', async (request, reply) => {
    let meta;
    try {
      meta = await discover();
    } catch (err) {
      request.log.warn({ err: (err as Error).message }, 'the suite identity service is not reachable');
      return html(reply, 502, refusal('The suite identity service is not reachable. Try again in a moment.'));
    }
    for (const [k, v] of pending) if (v.expires < now()) pending.delete(k);
    if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
    const state = random();
    const verifier = random();
    pending.set(state, { verifier, expires: now() + LOGIN_TTL_MS });
    const url = new URL(meta.authorization_endpoint);
    url.search = new URLSearchParams({
      client_id: input.clientId, response_type: 'code', scope: 'openid profile organization:*', redirect_uri: redirectUri, state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString();
    reply.header('set-cookie', `${LOGIN_COOKIE}=${state}; Path=/callback; Max-Age=${LOGIN_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`);
    return reply.redirect(url.toString());
  });

  app.get('/callback', async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const state = typeof q.state === 'string' ? q.state : '';
    const code = typeof q.code === 'string' ? q.code : '';
    reply.header('set-cookie', `${LOGIN_COOKIE}=; Path=/callback; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
    const entry = state ? pending.get(state) : undefined;
    if (state) pending.delete(state);
    const fromCookie = cookie(request, LOGIN_COOKIE);
    if (!entry || !fromCookie || !same(fromCookie, state) || entry.expires < now() || !code) {
      return html(reply, 400, refusal('The sign-in expired or did not start here. <a href="/login">Sign in again</a>.', true));
    }
    let identity;
    try {
      const meta = await discover();
      const res = await fetchImpl(meta.token_endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: input.clientId, client_secret: input.clientSecret, code_verifier: entry.verifier }).toString(),
      });
      const tokens = (await res.json()) as { access_token?: unknown };
      if (!res.ok || typeof tokens.access_token !== 'string') throw new TokenError('the identity service did not accept the sign-in');
      identity = await input.verifier.verify(tokens.access_token);
    } catch (err) {
      request.log.warn({ err: (err as Error).message }, 'sign-in through the suite failed');
      return html(reply, 502, refusal('The sign-in through the suite failed. <a href="/login">Try again</a>.', true));
    }
    if (identity.kind !== 'person') return html(reply, 403, refusal('DI Quality is for people; an agent or an application cannot sign in here.'));
    // Only the organizations where the token gives one of DI Quality's roles (roles per organization).
    const roles: Record<string, string[]> = {};
    for (const org of identity.organizations) {
      const held = rolesIn(identity, org).filter((r) => (ROLES as readonly string[]).includes(r));
      if (ORG.test(org) && held.length) roles[org] = held;
    }
    if (!Object.keys(roles).length) {
      return html(reply, 403, refusal('You hold no role in DI Quality in any organization. Ask an administrator of your organization for one (viewer, editor or admin).'));
    }
    const id = random();
    await input.sessions.save(sha256(id), { sub: identity.sub, name: identity.name, roles, organization: null, csrf: random(), expiresAt: new Date(now() + SESSION_TTL_MS) });
    reply.header('set-cookie', `${SESSION_COOKIE}=${id}; Path=/; Max-Age=${SESSION_TTL_MS / 1000}; HttpOnly; SameSite=Lax${secure}`);
    return reply.redirect('/');
  });

  app.post('/logout', async (request, reply) => {
    const found = await sessionOf(request);
    if (!found) return reply.redirect('/', 303);
    const problem = formProblem(request, found.session);
    if (problem) return html(reply, 403, refusal(problem));
    await input.sessions.end(found.idHash);
    reply.header('set-cookie', `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
    return reply.redirect('/', 303);
  });

  /** An address of the organization's pages from a form, normalised; anything else becomes the organization's start. */
  const addressIn = (org: string, address: string): string => {
    try {
      const u = new URL(address, origin);
      if (u.origin === origin && `${u.pathname}/`.startsWith(`/o/${org}/`)) return u.pathname + u.search;
    } catch {
      // not an address: the organization's start
    }
    return `/o/${org}`;
  };

  // The organization to work in from now on. The form only picks among the session's own, which the signed token gave.
  app.post('/organization', async (request, reply) => {
    const found = await sessionOf(request);
    if (!found) return reply.redirect('/', 303);
    const problem = formProblem(request, found.session);
    if (problem) return html(reply, 403, refusal(problem));
    const org = field(request, 'organization');
    if (!Object.hasOwn(found.session.roles, org)) return html(reply, 404, refusal('No such organization.'));
    await input.sessions.choose(found.idHash, org);
    return reply.redirect(addressIn(org, field(request, 'next')), 303);
  });

  // --- pages ---

  // The stylesheet (its name carries a hash of its content), the fonts and the marks: public, cached for good.
  app.get('/assets/:name', async (request, reply) => {
    const asset = WEB_ASSETS.assets.get((request.params as { name: string }).name);
    if (!asset) return reply.code(404).header('content-type', 'text/plain; charset=utf-8').send('Not found');
    return reply
      .header('content-type', asset.type)
      .header('cache-control', 'public, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      .header('cross-origin-resource-policy', 'same-origin')
      .send(asset.body);
  });

  /**
   * The session and the organization of a page, always the one the person works in now; null after answering. No
   * session: to the start; an organization where they hold no role: 404; another of theirs: the offer to switch, before
   * anything is read, so it says nothing of what is at the address.
   */
  const inOrg = async (request: FastifyRequest, reply: FastifyReply): Promise<{ session: Session; org: string; roles: string[] } | null> => {
    const found = await sessionOf(request);
    if (!found) {
      await reply.redirect('/', request.method === 'GET' ? 302 : 303);
      return null;
    }
    const { org } = request.params as { org: string };
    // Another organization, or one where the person holds no role, is not there for them.
    if (!Object.hasOwn(found.session.roles, org)) {
      await html(reply, 404, refusal('No such organization.'));
      return null;
    }
    const current = currentOrg(found.session)!;
    if (org !== current) {
      const next = request.method === 'POST' ? null : request.raw.url!;
      await html(reply, 409, switchPage({ csrf: found.session.csrf, current, org, next }));
      return null;
    }
    return { session: found.session, org, roles: found.session.roles[org]! };
  };

  /** A form that changes something: from this origin, with the form token, by an editor or admin (or `role`). */
  const changeBy = async (request: FastifyRequest, reply: FastifyReply, role: 'editor' | 'admin' = 'editor') => {
    const ctx = await inOrg(request, reply);
    if (!ctx) return null;
    const problem = formProblem(request, ctx.session);
    if (problem) {
      await html(reply, 403, refusal(problem));
      return null;
    }
    if (role === 'admin' ? !ctx.roles.includes('admin') : !canEdit(ctx.roles)) {
      await html(reply, 403, refusal(role === 'admin' ? 'Only an admin of DI Quality in this organization can do this.' : 'Only an editor or admin of DI Quality in this organization can do this.'));
      return null;
    }
    return ctx;
  };

  const shell = async (ctx: { session: Session; org: string }, body: string, trail?: string[]) => {
    const apps = input.suiteApps ? await input.suiteApps.forPerson(ctx.org, ctx.session.sub) : null;
    return page({ session: ctx.session, org: ctx.org, section: 'projects', apps, trail }, body);
  };

  /** The organization's DI Definition token as its page shows it; undefined without DI Definition. */
  const definitionView = async (org: string, problem?: string) => {
    if (!input.definition) return undefined;
    const stored = await input.store.definitionToken(org);
    return { canStore: !!input.tokenKey, token: stored ? { setBy: stored.setBy, setAt: stored.setAt } : null, problem };
  };

  const orgPage = async (ctx: { session: Session; org: string; roles: string[] }, reply: FastifyReply, status = 200, tokenProblem?: string) => {
    const [projects, definition] = await Promise.all([input.store.projects(ctx.org), definitionView(ctx.org, tokenProblem)]);
    return html(reply, status, await shell(ctx, projectsBody({ org: ctx.org, csrf: ctx.session.csrf, roles: ctx.roles, projects, definition })));
  };

  app.get('/o/:org', async (request, reply) => {
    const ctx = await inOrg(request, reply);
    if (!ctx) return reply;
    return orgPage(ctx, reply);
  });

  // The organization's own DI Definition criteria token (step 7 of docs/plan-wielodostepnosc.md): an admin stores,
  // replaces or removes it; it is sealed with QUALITY_TOKEN_KEY and never shown or logged.
  app.post('/o/:org/definition-token', async (request, reply) => {
    const ctx = await changeBy(request, reply, 'admin');
    if (!ctx) return reply;
    if (!input.definition) return html(reply, 404, refusal('DI Definition is not connected to this service.'));
    if (!input.tokenKey) return orgPage(ctx, reply, 409, 'The operator has not set QUALITY_TOKEN_KEY, so no token can be stored.');
    const token = field(request, 'token').trim();
    if (!DEFINITION_TOKEN.test(token)) return orgPage(ctx, reply, 400, 'That is not a DI Definition organization token: it starts with dit_.');
    await input.store.setDefinitionToken(ctx.org, seal(input.tokenKey, ctx.org, token), ctx.session.name, new Date(now()));
    input.definition.forget?.(ctx.org);
    return reply.redirect(`/o/${ctx.org}#definition`, 303);
  });

  app.post('/o/:org/definition-token/remove', async (request, reply) => {
    const ctx = await changeBy(request, reply, 'admin');
    if (!ctx) return reply;
    if (!input.definition) return html(reply, 404, refusal('DI Definition is not connected to this service.'));
    await input.store.removeDefinitionToken(ctx.org);
    input.definition.forget?.(ctx.org);
    return reply.redirect(`/o/${ctx.org}#definition`, 303);
  });

  app.post('/o/:org/projects', async (request, reply) => {
    const ctx = await changeBy(request, reply);
    if (!ctx) return reply;
    const values = { name: field(request, 'name').trim(), slug: field(request, 'slug').trim() };
    const again = async (status: number, problem: string) => html(reply, status, await shell(ctx, projectsBody({
      org: ctx.org, csrf: ctx.session.csrf, roles: ctx.roles, projects: await input.store.projects(ctx.org), problem, values,
    })));
    const problem = projectProblem(values);
    if (problem) return again(400, problem);
    try {
      await input.store.createProject({ organization: ctx.org, slug: values.slug, name: values.name, createdBy: ctx.session.name }, new Date(now()));
    } catch (err) {
      if (err instanceof ConflictError) return again(409, `${ctx.org} already has a project with the id ${values.slug}.`);
      throw err;
    }
    return reply.redirect(`/o/${ctx.org}/p/${values.slug}`, 303);
  });

  /** The project page; `extra` carries a token just created or a refusal, `list` which page of runs to show. */
  const projectPage = async (ctx: { session: Session; org: string; roles: string[] }, slug: string, reply: FastifyReply, status = 200,
    extra: { created?: { value: string; label: string; expiresAt: Date }; problem?: string } = {}, list: { environment?: string; page: number } = { page: 1 }) => {
    const project = await input.store.project(ctx.org, slug);
    if (!project) return html(reply, 404, refusal('No such project.'));
    const [tokens, events, environments, found, stories] = await Promise.all([
      input.store.tokens(project.id),
      input.store.events(project.id, 20),
      input.store.environments(project.id),
      input.store.runs(project.id, { environment: list.environment, offset: (list.page - 1) * RUNS_PER_PAGE, limit: RUNS_PER_PAGE + 1 }),
      input.store.stories(project.id, STORIES_SHOWN),
    ]);
    const runs: RunsList = { runs: found.slice(0, RUNS_PER_PAGE), environments, environment: list.environment, page: list.page, hasMore: found.length > RUNS_PER_PAGE };
    return html(reply, status, await shell(ctx, projectBody({
      org: ctx.org, csrf: ctx.session.csrf, roles: ctx.roles, project, tokens, events, now: new Date(now()), publicUrl: origin, issuer: input.issuer,
      retentionDays: input.retentionDays, runs, stories, definition: !!input.definition, ...extra,
    }), [project.name]));
  };

  app.get('/o/:org/p/:slug', async (request, reply) => {
    const ctx = await inOrg(request, reply);
    if (!ctx) return reply;
    const q = request.query as Record<string, unknown>;
    const env = typeof q.env === 'string' ? q.env : '';
    const pageText = typeof q.page === 'string' ? q.page : '1';
    if ((env && !IDENTIFIER.test(env)) || !/^[1-9]\d{0,3}$/.test(pageText) || Number(pageText) > MAX_RUN_PAGE) {
      return html(reply, 400, refusal('That is not a page of runs.'));
    }
    return projectPage(ctx, (request.params as { slug: string }).slug, reply, 200, {}, { environment: env || undefined, page: Number(pageText) });
  });

  /** The project and the run of a run's address; null after answering 404. */
  const runOf = async (request: FastifyRequest, reply: FastifyReply, org: string) => {
    const { slug, id } = request.params as { slug: string; id: string };
    const project = STABLE_ID.test(id) ? await input.store.project(org, slug) : null;
    const run = project ? await input.store.run(project.id, id) : null;
    if (!project || !run) {
      await html(reply, 404, refusal('No such run. Runs older than the retention period are removed.'));
      return null;
    }
    return { project, run };
  };

  app.get('/o/:org/p/:slug/e/:id', async (request, reply) => {
    const ctx = await inOrg(request, reply);
    if (!ctx) return reply;
    const found = await runOf(request, reply, ctx.org);
    if (!found) return reply;
    const { project, run } = found;
    const [results, criteria, junit, report] = await Promise.all([
      input.store.runFile(project.id, run.id, 'results.json'),
      input.store.runCriteria(project.id, run.id),
      input.store.runFile(project.id, run.id, 'junit.xml'),
      input.store.runFile(project.id, run.id, 'report.html'),
    ]);
    return html(reply, 200, await shell(ctx, runBody({
      org: ctx.org, project, run, details: runDetails(results), criteria, files: { junit: junit !== null, report: report !== null },
    }), [project.name, run.scenario ?? run.id]));
  });

  // A story: its criteria from DI Definition (in the project's workspace, for this organization only) and the newest
  // result per environment from the runs that name them. DI Definition failing never fails the page.
  app.get('/o/:org/p/:slug/s/:key', async (request, reply) => {
    const ctx = await inOrg(request, reply);
    if (!ctx) return reply;
    const { slug, key } = request.params as { slug: string; key: string };
    const project = KEY.test(key) && key.length <= 50 ? await input.store.project(ctx.org, slug) : null;
    if (!project) return html(reply, 404, refusal('No such story.'));
    const [coverage, runs, lookup] = await Promise.all([
      input.store.storyCoverage(project.id, key),
      input.store.storyRuns(project.id, key, 20),
      input.definition ? input.definition.story(ctx.org, project.definitionWorkspace, key) : Promise.resolve(null),
    ]);
    if (lookup?.state !== 'found' && !runs.length) return html(reply, 404, refusal('No such story: no run of this project names it.'));
    const criteria = lookup?.state === 'found' ? lookup.story.criteria : null;
    return html(reply, 200, await shell(ctx, storyBody({ org: ctx.org, project, key, lookup, coverage: storyCoverage(criteria, coverage), runs }), [project.name, key]));
  });

  /** A project's Test trust page (DV8 step 3); `problem` carries a refused form. */
  const trustPage = async (ctx: { session: Session; org: string; roles: string[] }, slug: string, reply: FastifyReply, status = 200, problem?: string) => {
    const project = await input.store.project(ctx.org, slug);
    if (!project) return html(reply, 404, refusal('No such project.'));
    const at = new Date(now());
    const [data, ignores] = await Promise.all([input.store.trustData(project.id, windowStart(at)), input.store.ignores(project.id)]);
    const all = wasteProposals(data.cases, at);
    const proposalOf = (kind: ProposalKind, subject: string) => all.find((p) => p.kind === kind && proposalSubject(p) === subject) ?? null;
    const ignoredNow = new Set(ignores.map((i) => JSON.stringify([i.kind, i.subject])));
    return html(reply, status, await shell(ctx, trustBody({
      org: ctx.org, csrf: ctx.session.csrf, roles: ctx.roles, project, problem,
      figures: trustFigures(data.runs, data.cases, at),
      flaky: flakyCases(data.cases, at),
      proposals: all.filter((p) => !ignoredNow.has(JSON.stringify([p.kind, proposalSubject(p)]))),
      ignored: ignores.map((ignore) => ({ ignore, proposal: proposalOf(ignore.kind, ignore.subject) })),
      slowest: slowestNeverFailed(data.cases, at),
    }), [project.name, 'Test trust']));
  };

  app.get('/o/:org/p/:slug/trust', async (request, reply) => {
    const ctx = await inOrg(request, reply);
    if (!ctx) return reply;
    return trustPage(ctx, (request.params as { slug: string }).slug, reply);
  });

  // A test case over the runs still kept, with its flaky marks in the window and their evidence.
  app.get('/o/:org/p/:slug/t/:case', async (request, reply) => {
    const ctx = await inOrg(request, reply);
    if (!ctx) return reply;
    const { slug, case: testCase } = request.params as { slug: string; case: string };
    const project = STABLE_ID.test(testCase) ? await input.store.project(ctx.org, slug) : null;
    if (!project) return html(reply, 404, refusal('No such test case.'));
    const at = new Date(now());
    const { cases } = await input.store.trustData(project.id, new Date(0), { testCases: [testCase] });
    if (!cases.length) return html(reply, 404, refusal('No such test case: no run still kept has it.'));
    const observations = [...cases].sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime() || (a.runId < b.runId ? 1 : -1));
    return html(reply, 200, await shell(ctx, testCaseBody({ org: ctx.org, project, testCase, now: at, observations, flaky: flakyCases(cases, at) }), [project.name, testCase]));
  });

  /** The proposal a form names: its kind and subject, both checked; null when they are not a proposal's shape. */
  const proposalField = (request: FastifyRequest): { kind: ProposalKind; subject: string } | null => {
    const kind = field(request, 'kind') as ProposalKind;
    const subject = field(request, 'subject');
    if (!PROPOSAL_KINDS.includes(kind) || !subject || subject.length > 200) return null;
    if (kind === 'always_cancelled' && !STABLE_ID.test(subject)) return null;
    return { kind, subject };
  };

  // Decision 4: an editor ignores a proposal with a reason; nothing is disabled or removed, and the history says who.
  app.post('/o/:org/p/:slug/trust/ignore', async (request, reply) => {
    const ctx = await changeBy(request, reply);
    if (!ctx) return reply;
    const { slug } = request.params as { slug: string };
    const project = await input.store.project(ctx.org, slug);
    if (!project) return html(reply, 404, refusal('No such project.'));
    const named = proposalField(request);
    if (!named) return html(reply, 404, refusal('No such proposal.'));
    const reason = field(request, 'reason').trim();
    if (!reason || reason.length > MAX_IGNORE_REASON) return trustPage(ctx, slug, reply, 400, `Say why, in 1–${MAX_IGNORE_REASON} characters.`);
    const at = new Date(now());
    const { cases } = await input.store.trustData(project.id, windowStart(at));
    if (!wasteProposals(cases, at).some((p) => p.kind === named.kind && proposalSubject(p) === named.subject)) {
      return trustPage(ctx, slug, reply, 409, 'That is no longer proposed: newer runs changed it.');
    }
    await input.store.ignoreProposal(project.id, { ...named, reason, ignoredBy: ctx.session.name }, at);
    return reply.redirect(`/o/${ctx.org}/p/${slug}/trust#proposals`, 303);
  });

  app.post('/o/:org/p/:slug/trust/restore', async (request, reply) => {
    const ctx = await changeBy(request, reply);
    if (!ctx) return reply;
    const { slug } = request.params as { slug: string };
    const project = await input.store.project(ctx.org, slug);
    const named = proposalField(request);
    if (!project || !named || !(await input.store.restoreProposal(project.id, named.kind, named.subject, ctx.session.name, new Date(now())))) {
      return html(reply, 404, refusal('No such ignored proposal.'));
    }
    return reply.redirect(`/o/${ctx.org}/p/${slug}/trust#proposals`, 303);
  });

  app.post('/o/:org/p/:slug/definition', async (request, reply) => {
    const ctx = await changeBy(request, reply);
    if (!ctx) return reply;
    const { slug } = request.params as { slug: string };
    const project = await input.store.project(ctx.org, slug);
    if (!project) return html(reply, 404, refusal('No such project.'));
    const workspace = field(request, 'workspace').trim();
    if (!DEFINITION_WORKSPACE.test(workspace)) {
      return projectPage(ctx, slug, reply, 400, { problem: "The DI Definition workspace is its id: lowercase letters, digits and '-', at most 40, like default." });
    }
    if (workspace !== project.definitionWorkspace) await input.store.setDefinitionWorkspace(project.id, workspace, ctx.session.name, new Date(now()));
    return reply.redirect(`/o/${ctx.org}/p/${slug}`, 303);
  });

  const FILES: Record<string, { name: RunFileName; type: string; attachment: boolean }> = {
    'report.html': { name: 'report.html', type: 'text/html; charset=utf-8', attachment: false },
    'results.json': { name: 'results.json', type: 'application/json', attachment: true },
    'junit.xml': { name: 'junit.xml', type: 'application/xml', attachment: true },
  };

  // A run's files, as they came: the report in the sandbox of REPORT_CSP, the rest as downloads. No cookie is set here.
  for (const [file, kind] of Object.entries(FILES)) {
    app.get(`/o/:org/p/:slug/e/:id/${file}`, async (request, reply) => {
      const ctx = await inOrg(request, reply);
      if (!ctx) return reply;
      const found = await runOf(request, reply, ctx.org);
      if (!found) return reply;
      const bytes = await input.store.runFile(found.project.id, found.run.id, kind.name);
      if (!bytes) return html(reply, 404, refusal(`This run has no ${file}.`));
      reply
        .header('content-type', kind.type)
        .header('content-security-policy', REPORT_CSP)
        .header('x-content-type-options', 'nosniff')
        .header('referrer-policy', 'no-referrer')
        .header('cross-origin-resource-policy', 'same-origin')
        .header('cache-control', 'private, no-store');
      if (kind.attachment) reply.header('content-disposition', `attachment; filename="${found.run.id.replace(/[^a-z0-9_.-]/g, '_')}-${file}"`);
      return reply.code(200).send(bytes);
    });
  }

  app.post('/o/:org/p/:slug/tokens', async (request, reply) => {
    const ctx = await changeBy(request, reply);
    if (!ctx) return reply;
    const { slug } = request.params as { slug: string };
    const project = await input.store.project(ctx.org, slug);
    if (!project) return html(reply, 404, refusal('No such project.'));
    const label = field(request, 'label').trim();
    const days = Number(field(request, 'days') || DEFAULT_TOKEN_DAYS);
    if (!label || label.length > MAX_TOKEN_LABEL) return projectPage(ctx, slug, reply, 400, { problem: `The label must be 1–${MAX_TOKEN_LABEL} characters.` });
    if (!(TOKEN_DAYS as readonly number[]).includes(days)) return projectPage(ctx, slug, reply, 400, { problem: `A token is valid for ${TOKEN_DAYS.join(', ')} days.` });
    const { value, hash } = newUploadToken();
    const expiresAt = new Date(now() + days * 24 * 60 * 60 * 1000);
    try {
      await input.store.createToken(project.id, { hash, label, createdBy: ctx.session.name, expiresAt }, new Date(now()));
    } catch (err) {
      if (err instanceof ConflictError) return projectPage(ctx, slug, reply, 409, { problem: 'The project already has 10 working upload tokens. Revoke one first.' });
      throw err;
    }
    // Shown on this answer only (no redirect: the value is never stored, so it cannot be shown again).
    return projectPage(ctx, slug, reply, 201, { created: { value, label, expiresAt } });
  });

  app.post('/o/:org/p/:slug/tokens/:id/revoke', async (request, reply) => {
    const ctx = await changeBy(request, reply);
    if (!ctx) return reply;
    const { slug, id } = request.params as { slug: string; id: string };
    const project = await input.store.project(ctx.org, slug);
    if (!project || !/^\d{1,15}$/.test(id)) return html(reply, 404, refusal('No such upload token.'));
    if (!(await input.store.revokeToken(project.id, Number(id), ctx.session.name, new Date(now())))) return html(reply, 404, refusal('No such upload token.'));
    return reply.redirect(`/o/${ctx.org}/p/${slug}`, 303);
  });

  app.post('/o/:org/p/:slug/delete', async (request, reply) => {
    const ctx = await changeBy(request, reply, 'admin');
    if (!ctx) return reply;
    const { slug } = request.params as { slug: string };
    const project = await input.store.project(ctx.org, slug);
    if (!project) return html(reply, 404, refusal('No such project.'));
    if (field(request, 'confirm').trim() !== project.name) {
      return projectPage(ctx, slug, reply, 400, { problem: "The name typed does not match the project's name; nothing was deleted." });
    }
    await input.store.deleteProject(project.id);
    return reply.redirect(`/o/${ctx.org}`, 303);
  });
}
