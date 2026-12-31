import { ICON_SHAPES, STYLESHEET, markOf } from './assets.ts';
import { DEFAULT_TOKEN_DAYS, MAX_ACTIVE_TOKENS, MAX_PROJECT_NAME, MAX_TOKEN_LABEL, TOKEN_DAYS } from '../quality/model.ts';
import type { CaseRow, CriterionResult, RunDetails } from '../quality/model.ts';
import type { Project, ProjectEvent, Run, StorySummary, TrustIgnore, UploadToken } from '../quality/store.ts';
import { MAX_IGNORE_REASON, TRUST_WINDOW_DAYS, proposalSubject } from '../quality/trust.ts';
import type { CaseObservation, FlakyCase, SlowCase, TrustFigures, WasteProposal } from '../quality/trust.ts';
import type { CoverageCell, StoryCoverage } from '../quality/coverage.ts';
import type { StoryLookup } from '../quality/definition.ts';
import type { Session } from './sessions.ts';
import type { SuiteAppsList } from './suite-apps.ts';

/**
 * DI Quality's pages: plain HTML from the server in the suite's look (one stylesheet, no script: the CSP allows none),
 * forms posting back with the session's form token. Every value from a token, the identity service or a request is
 * escaped. The shell, the states and the tiles are the suite's shared dis-* classes (the pinned components.css); dq-*
 * are this service's own (src/web/assets/quality.css).
 */
export const escape = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const APP_ID = 'di-quality';
export const APP_NAME = 'DI Quality';

/** DI Quality's roles from the lowest to the highest (keycloak/suite.json in dbqm45/di-identity). */
export const ROLES = ['viewer', 'editor', 'admin'] as const;

const svg = (paths: string, size = 20) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  projects: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/><path d="m8 14 2 2 4-4"/>',
  ...ICON_SHAPES,
} as const;

export type PillKind = 'ok' | 'progress' | 'waiting' | 'problem' | 'neutral';

/** A state as the suite shows it: an icon and a word, never colour alone. */
export const pill = (kind: PillKind, label: string) => `<span class="dis-pill dis-pill--${kind}">${svg(ICONS[kind], 14)}<span>${escape(label)}</span></span>`;

/** Initials for a tile: "DI Release Control" → "RC", "acme-corp" → "AC". */
export const initials = (name: string) =>
  name.replace(/^DI\s+/, '').split(/[\s_-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** An application's tile: its mark from the suite's design, or its initials. The name stands beside it. */
const appTile = (clientId: string, name: string, size: '' | ' dis-mark-tile--lg' = '') => {
  const mark = markOf(clientId);
  return `<span class="dis-mark-tile${size}" aria-hidden="true"${mark ? `><img src="${mark}" alt="">` : `>${escape(initials(name))}`}</span>`;
};

const head = (title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><link rel="icon" href="/assets/mark-${APP_ID}.svg" type="image/svg+xml"><link rel="stylesheet" href="${STYLESHEET}"></head>`;

/** The highest of DI Quality's roles in a list, as a word for the sidebar. */
export const roleLabel = (roles: string[]): string => {
  const top = [...ROLES].reverse().find((r) => roles.includes(r));
  return top ? top[0]!.toUpperCase() + top.slice(1) : 'Member';
};

/** The top bar's menus share a name, so the browser keeps one of them open at a time. */
const TOP_MENUS = 'dq-top';

/**
 * The suite's app switcher (di-contract 0.38.0): the person's applications in this organization from the identity
 * service, DI Quality marked as the current one. An application without access or without a page is shown locked. When
 * the list cannot be read the menu shows DI Quality alone and says so.
 */
export function appSwitcher(list: SuiteAppsList | null): string {
  const apps = list?.applications ?? [];
  const tiles = [{ app: APP_ID, name: APP_NAME, url: null as string | null, access: true }, ...apps.filter((a) => a.app !== APP_ID)].map((a) => {
    const glyph = `${appTile(a.app, a.name, ' dis-mark-tile--lg')}<span class="dis-swtile__label">${escape(a.name)}</span>`;
    if (a.app === APP_ID) return `<span class="dis-swtile is-current" aria-current="page" data-app="${APP_ID}">${glyph}</span>`;
    if (!a.access) return `<span class="dis-swtile is-locked" data-app="${escape(a.app)}">${glyph}<span class="dis-swtile__note">no access</span></span>`;
    return a.url
      ? `<a class="dis-swtile" data-app="${escape(a.app)}" href="${escape(a.url)}" rel="noopener noreferrer">${glyph}</a>`
      : `<span class="dis-swtile is-locked" data-app="${escape(a.app)}">${glyph}<span class="dis-swtile__note">no page here</span></span>`;
  });
  const foot = list ? '' : '<div class="dis-switcher__foot">The other applications cannot be shown right now.</div>';
  return `<details class="dis-menu-pop" name="${TOP_MENUS}"><summary class="dis-iconbtn" aria-label="DI Suite applications" title="DI Suite applications">${svg(ICONS.grid)}</summary>
<div class="dis-switcher"><div class="dis-switcher__head"><span class="dis-switcher__title">DI Suite</span></div>
<div class="dis-switcher__card"><div class="dis-switcher__label">Applications</div><div class="dis-switcher__grid">${tiles.join('')}</div></div>${foot}</div></details>`;
}

/**
 * The organization the person works in and, in the menu, their others with the role held in each: a form, because
 * choosing one changes the session. Nothing for a person of one organization.
 */
export function orgSwitcher(session: Session, current: string): string {
  const orgs = Object.keys(session.roles).sort();
  if (orgs.length < 2) return '';
  const tile = (o: string) => `<span class="dis-mark-tile dis-mark-tile--sm" aria-hidden="true">${escape(initials(o))}</span>`;
  const items = orgs.map((o) => {
    const inner = `${tile(o)}<span class="dis-snav__label">${escape(o)}</span><span class="dis-snav__state">${roleLabel(session.roles[o]!)}</span>`;
    return o === current
      ? `<div class="dis-snav is-active" aria-current="true">${inner}</div>`
      : `<button type="submit" class="dis-snav" name="organization" value="${escape(o)}">${inner}</button>`;
  }).join('');
  return `<details class="dis-menu-pop dq-org" name="${TOP_MENUS}"><summary class="dis-ws" title="Switch organization">${tile(current)}<span class="dis-sr">Organization: </span><span class="dq-org__name">${escape(current)}</span>${svg(ICONS.chevron, 16)}</summary>
<div class="dis-pop"><form method="post" action="/organization" class="dis-pop__card">${csrfField(session.csrf)}${items}</form></div></details>`;
}

export interface PageContext {
  session: Session;
  org: string;
  section: 'projects';
  apps: SuiteAppsList | null;
  /** Further steps of the breadcrumb after the section (the section then links to its page); the last is the page. */
  trail?: string[];
}

const NAV: [PageContext['section'], string][] = [['projects', 'Projects']];

/** A page in the suite's shell: the sidebar (application, organization, menu, the person), the top bar and the content. */
export function page(ctx: PageContext, body: string): string {
  const org = escape(ctx.org);
  const here = NAV.find(([s]) => s === ctx.section)?.[1] ?? '';
  const links = NAV.map(([section, label]) =>
    `<a class="dis-snav${section === ctx.section ? ' is-active" aria-current="page' : ''}" href="/o/${org}">${svg(ICONS[section])}<span class="dis-snav__label">${label}</span></a>`).join('');
  const wsInner = `<span class="dis-mark-tile dis-mark-tile--sm" aria-hidden="true">${escape(initials(ctx.org))}</span><span class="dis-ws__text"><span class="dis-ws__name">${org}</span><span class="dis-ws__org">Organization</span></span>`;
  // On a phone the menu folds under a Menu button: a checkbox and its label, no script (dis-menu in components.css).
  const trail = ctx.trail ?? [];
  return `${head([...[...trail].reverse(), here, ctx.org, APP_NAME].join(' · '))}<body class="dis-app"><div class="dis-shell">
<aside class="dis-sidebar">
<input type="checkbox" id="dq-menu" class="dis-menu-toggle">
<div class="dis-sidebar__app">${appTile(APP_ID, APP_NAME)}<span class="dis-sidebar__app-text"><span class="dis-sidebar__app-name">${APP_NAME}</span><span class="dis-sidebar__app-code">DI Suite</span></span><label for="dq-menu" class="dis-iconbtn dis-menu-button" title="Menu">${svg(ICONS.menu)}<span class="dis-sr">Menu</span></label></div>
<div class="dis-menu">
<div class="dis-ws">${wsInner}</div>
<nav class="dis-sidebar__group" aria-label="Quality">${links}</nav>
<div class="dis-sidebar__spacer"></div>
<div class="dis-sidebar__user"><span class="dis-avatar dis-avatar--me" aria-hidden="true">${escape(initials(ctx.session.name))}</span><span class="dis-sidebar__user-text"><span class="dis-sidebar__user-name">${escape(ctx.session.name)}</span><span class="dis-sidebar__user-role">${roleLabel(ctx.session.roles[ctx.org] ?? [])}</span></span>
<form class="dq-inline" method="post" action="/logout"><input type="hidden" name="csrf" value="${escape(ctx.session.csrf)}"><button type="submit" class="dis-btn dis-btn--ghost dis-btn--sm">Sign out</button></form></div>
</div>
</aside>
<main class="dis-main"><div class="dis-page">
<header class="dis-topbar"><nav class="dis-crumbs" aria-label="Breadcrumb">${APP_NAME}<span class="dis-crumbs__sep">/</span>${org}<span class="dis-crumbs__sep">/</span>${trail.length
    ? `<a href="/o/${org}">${here}</a>${trail.map((t, i) => `<span class="dis-crumbs__sep">/</span>${i === trail.length - 1 ? `<span class="dis-crumbs__here" aria-current="page">${escape(t)}</span>` : escape(t)}`).join('')}`
    : `<span class="dis-crumbs__here" aria-current="page">${here}</span>`}</nav>
<div class="dis-topbar__right">${orgSwitcher(ctx.session, ctx.org)}${appSwitcher(ctx.apps)}</div></header>
<div class="dis-content dq-content">${body}</div></div></main></div></body></html>`;
}

export const canEdit = (roles: string[]) => roles.includes('editor') || roles.includes('admin');

/** A time as people in the suite read it: "14 Dec 2026, 10:05 UTC". */
export const when = (d: Date | null): string =>
  d ? `${d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })} UTC` : '—';
const day = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const problemBanner = (problem: string | undefined) => problem
  ? `<div class="dis-banner dis-banner--problem" role="alert"><span class="dis-attn__icon dis-attn__icon--problem">${svg(ICONS.problem)}</span><div class="dis-banner__text"><div class="dis-banner__title">Not saved</div><div>${escape(problem)}</div></div></div>`
  : '';

const csrfField = (csrf: string) => `<input type="hidden" name="csrf" value="${escape(csrf)}">`;

export interface ProjectsView {
  org: string;
  csrf: string;
  roles: string[];
  projects: Project[];
  /** A refused new project: the reason and what was typed. */
  problem?: string;
  values?: { name: string; slug: string };
  /** The organization's DI Definition criteria token; left out when DI Definition is not connected. */
  definition?: DefinitionTokenView;
}

export interface DefinitionTokenView {
  /** QUALITY_TOKEN_KEY is set, so a token can be stored. */
  canStore: boolean;
  /** Who stored the token and when (never the token), or null. */
  token: { setBy: string; setAt: Date } | null;
  /** A refused token: the reason. */
  problem?: string;
}

/** The shape of a DI Definition organization token (dbqm45/ci_for_sdlc packages/server/src/api-tokens.ts). */
export const DEFINITION_TOKEN = /^dit_[A-Za-z0-9_-]{32,128}$/;

/** The organization's DI Definition criteria token: its state for everyone, the form for an admin. */
function definitionTokenSection(v: ProjectsView & { definition: DefinitionTokenView }): string {
  const org = escape(v.org);
  const d = v.definition;
  const admin = v.roles.includes('admin');
  const state = d.token
    ? `<p>${pill('ok', 'Token stored')} Stored by ${escape(d.token.setBy)}, ${escape(when(d.token.setAt))}. Stories of ${org} are read with it.</p>`
    : `<p>${pill('neutral', 'No token')} Stories are read with DI Quality's own access, which DI Definition gives only for its suite organization.</p>`;
  let action: string;
  if (!admin) action = `<p class="dis-muted">An admin of DI Quality in ${org} stores the token.</p>`;
  else if (!d.canStore) action = `<p class="dis-muted">The operator of this installation has not set QUALITY_TOKEN_KEY, so no token can be stored yet.</p>`;
  else {
    const base = `/o/${org}/definition-token`;
    action = `${problemBanner(d.problem)}<form method="post" action="${base}" class="dq-form">${csrfField(v.csrf)}
<div class="dis-field"><label class="dis-label" for="definition-token">${d.token ? 'New criteria token' : 'Criteria token'}</label><input class="dis-input dis-mono" id="definition-token" name="token" type="password" required autocomplete="off" maxlength="140" aria-describedby="definition-token-hint"><span class="dis-hint" id="definition-token-hint">An admin of ${org} makes it in DI Definition: Settings, organization tokens, scope criteria. It starts with dit_ and is never shown here again.</span></div>
<div class="dis-actions"><button type="submit" class="dis-btn dis-btn--primary">${d.token ? 'Replace token' : 'Store token'}</button></div></form>${
  d.token ? `<form method="post" action="${base}/remove" class="dq-inline">${csrfField(v.csrf)}<button type="submit" class="dis-btn dis-btn--danger dis-btn--sm">Remove token</button></form>` : ''}`;
  }
  return `<section class="dis-frame" id="definition"><div class="dis-frame__head"><h2 class="dis-frame__title">DI Definition criteria token</h2><span class="dis-muted">acceptance criteria of the stories</span></div>
<div class="dis-card dis-card--pad-lg">${state}${action}</div></section>`;
}

/** The projects of an organization: each with its runs received, and for an editor the form for a new one. */
/** The New project form: what was typed stays after a refusal. */
function projectForm(v: ProjectsView): string {
  return `${problemBanner(v.problem)}<form method="post" action="/o/${escape(v.org)}/projects" class="dq-form">${csrfField(v.csrf)}
<div class="dis-field"><label class="dis-label" for="name">Name</label><input class="dis-input" id="name" name="name" type="text" required maxlength="${MAX_PROJECT_NAME}" value="${escape(v.values?.name)}"></div>
<div class="dis-field"><label class="dis-label" for="slug">Project id</label><input class="dis-input dis-mono" id="slug" name="slug" type="text" required maxlength="64" pattern="[a-z][a-z0-9_\-]{0,63}" value="${escape(v.values?.slug)}" aria-describedby="slug-hint"><span class="dis-hint" id="slug-hint">project.id in the team's qa.yaml: lowercase letters, digits, '-' or '_'. It cannot change later.</span></div>
<div class="dis-actions"><button type="submit" class="dis-btn dis-btn--primary">Create project</button></div></form>`;
}

/** One step of a Get started guide: its number and title, its state, then what to do. */
const STEP_PILL = { done: () => pill('ok', 'Done'), next: () => pill('waiting', 'Next'), todo: () => pill('neutral', 'To do'), optional: () => pill('neutral', 'Optional') };
const step = (n: number, title: string, state: keyof typeof STEP_PILL, body: string) =>
  `<li class="dq-step" data-step="${state}"><div class="dq-step__head"><h3 class="dq-step__title">${n}. ${escape(title)}</h3>${STEP_PILL[state]()}</div>${body}</li>`;

/** A snippet to copy: no script on these pages, so a block that scrolls on its own and can be selected. */
const snippet = (label: string, text: string) =>
  `<pre class="dq-code" tabindex="0" role="region" aria-label="${escape(label)}"><code>${escape(text)}</code></pre>`;

export function projectsBody(v: ProjectsView): string {
  const org = escape(v.org);
  const editor = canEdit(v.roles);
  if (!v.projects.length) {
    const first = editor
      ? `<p>One project per tested application: its id is <code>project.id</code> in that application's qa.yaml.</p>${projectForm(v)}`
      : `<p>An editor or admin of ${org} creates the project; you can read everything here once it has runs.</p>`;
    return `<h1 class="dis-h1">Projects</h1>
<p class="dis-lead">The test runs of ${org}: each project's runs, their report and the acceptance criteria they cover.</p>
<section class="dis-frame" data-state="empty"><div class="dis-frame__head"><h2 class="dis-frame__title">Get started</h2>${pill('neutral', 'No projects yet')}</div>
<div class="dis-card dis-card--pad-lg"><ol class="dq-steps">
${step(1, 'Create the project', 'next', first)}
${step(2, 'Choose how runs get here', 'todo', '<p>From a laptop: <code>qa login</code>, in your own name, no token. From CI: an upload token, made on the project\'s page.</p>')}
${step(3, 'Run qa test', 'todo', '<p>Each run sends its results and report here. The project\'s page shows the exact lines to copy.</p>')}
</ol></div></section>${v.definition ? definitionTokenSection({ ...v, definition: v.definition }) : ''}`;
  }
  const form = editor
    ? `<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">New project</h2><span class="dis-muted">one per qa.yaml</span></div>
<div class="dis-card dis-card--pad-lg">${projectForm(v)}</div></section>`
    : '';
  const list = `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="Projects"><table class="dis-table"><thead><tr><th scope="col">Project</th><th scope="col">Project id</th><th scope="col">Runs received</th><th scope="col">Last run received</th></tr></thead><tbody>${
    v.projects.map((p) => `<tr><td><a href="/o/${org}/p/${escape(p.slug)}">${escape(p.name)}</a></td><td><span class="dis-mono">${escape(p.slug)}</span></td><td>${p.executions}</td><td>${p.lastUploadAt ? when(p.lastUploadAt) : pill('neutral', 'None yet')}</td></tr>`).join('')
  }</tbody></table></div>`;
  return `<h1 class="dis-h1">Projects</h1>
<p class="dis-lead">The test runs of ${org}: each project's runs, their report and the acceptance criteria they cover.</p>
${list}${form}${v.definition ? definitionTokenSection({ ...v, definition: v.definition }) : ''}`;
}

/** The qa release whose GitHub Action the guide names (its quality-* inputs exist since 0.2.3). */
export const QA_ACTION = 'dbqm45/qa-platform/.github/actions/qa-test@v0.2.4';

/** The project's Get started guide until its first run arrives, with its own id and this service's address. */
function projectGuide(v: ProjectView, working: number): string {
  const slug = v.project.slug;
  const editor = canEdit(v.roles);
  const hasToken = working > 0 || Boolean(v.created);
  const yaml = `project:\n  id: ${slug}`;
  const laptop = `export QA_SUITE_ISSUER=${v.issuer}\nexport QA_QUALITY_URL=${v.publicUrl}\nuv run qa login\nuv run qa test -c <application folder>/qa.yaml`;
  const ci = `- uses: ${QA_ACTION}\n  with:\n    quality-url: \${{ vars.QA_QUALITY_URL }}\n    quality-token: \${{ secrets.QA_QUALITY_TOKEN }}`;
  const gherkin = `@PAY-124\nFeature: PAY-124 Delete a saved card\n\n  @PAY-124:AC-1\n  Scenario: PAY-124/AC-1 The user deletes a saved card`;
  const tokenNote = hasToken
    ? `The project has a working token in <a href="#upload-tokens">Upload tokens</a>; its value was shown once, when it was made.`
    : editor
      ? `Make one in <a href="#upload-tokens">Upload tokens</a> below; its value is shown once.`
      : `An editor or admin of ${escape(v.org)} makes one in <a href="#upload-tokens">Upload tokens</a> below.`;
  const run = `<p>In the tested application's <code>qa.yaml</code>, the project id must be <code>${escape(slug)}</code> (<code>uv run qa init --id ${escape(slug)} &lt;application folder&gt;</code> sets it for a new one):</p>
${snippet('qa.yaml', yaml)}
<h4 class="dq-step__way">From a laptop, signed in as yourself</h4>
<p>No token: <code>qa login</code> shows a code to confirm in the browser, and each run is sent in your name. ${editor ? 'You' : 'Editors and admins'} can send runs this way (<code>qa</code> 0.2.5 or newer, from a checkout of <code>dbqm45/qa-platform</code>):</p>
${snippet('Commands for a laptop', laptop)}
<p>A sign-in works in one organization. When you are an editor or admin in more than one, sign in to this one with <code>uv run qa login --organization ${escape(v.org)}</code>.</p>
<h4 class="dq-step__way">From CI, with an upload token</h4>
<p>${tokenNote} In GitHub Actions, set the variable <code>QA_QUALITY_URL=${escape(v.publicUrl)}</code> and the secret <code>QA_QUALITY_TOKEN</code>:</p>
${snippet('GitHub Actions step', ci)}`;
  return `<section class="dis-frame" data-state="getting-started"><div class="dis-frame__head"><h2 class="dis-frame__title">Get started</h2><span class="dis-muted">until the first run arrives</span></div>
<div class="dis-card dis-card--pad-lg"><ol class="dq-steps">
${step(1, 'Create the project', 'done', `<p>Project id <code>${escape(slug)}</code>.</p>`)}
${step(2, 'Send the first run', 'next', run)}
${step(3, 'Name the stories', 'optional', `<p>Tag scenarios with their story from DI Definition and its acceptance criteria: the story then appears under Stories, with each criterion's result per environment.</p>
${snippet('Tags in a feature file', gherkin)}`)}
</ol></div></section>`;
}

const EVENT_TEXT: Record<ProjectEvent['kind'], string> = {
  project_created: 'created the project',
  token_created: 'created the upload token',
  token_revoked: 'revoked the upload token',
  execution_received: 'sent the run',
  definition_workspace_set: 'set the DI Definition workspace to',
  proposal_ignored: 'ignored the proposal for',
  proposal_restored: 'listed again the proposal for',
};

/** A token's state as a pill: working, expiring within 30 days, expired or revoked. */
export function tokenState(t: UploadToken, now: Date): string {
  if (t.revokedAt) return pill('neutral', 'Revoked');
  if (t.expiresAt <= now) return pill('neutral', 'Expired');
  if (t.expiresAt.getTime() - now.getTime() < 30 * 24 * 60 * 60 * 1000) return pill('waiting', 'Expires soon');
  return pill('ok', 'Working');
}

/** A run's or a test case's outcome as a pill. */
export function outcome(status: string): string {
  switch (status) {
    case 'passed': return pill('ok', 'Passed');
    case 'failed': return pill('problem', 'Failed');
    case 'error': return pill('problem', 'Error');
    case 'cancelled': return pill('neutral', 'Cancelled');
    default: return pill('neutral', status);
  }
}

/** A duration as people read it: "850 ms", "42 s", "3 min 5 s", "1 h 2 min". */
export function duration(ms: number | null): string {
  if (ms === null) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(s / 3600)} h${Math.floor((s % 3600) / 60) ? ` ${Math.floor((s % 3600) / 60)} min` : ''}`;
}

/** "3 passed · 1 failed" from a run's counts, only the parts that are not zero. */
export function countsText(c: Run['counts']): string {
  const parts = [[c.passed, 'passed'], [c.failed, 'failed'], [c.errored, 'error'], [c.skipped, 'skipped']] as const;
  const shown = parts.filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`);
  return shown.length ? shown.join(' · ') : `${c.total} test cases`;
}

/** What the project page lists of its runs: one page of them, and the environment filter. */
export interface RunsList {
  runs: Run[];
  environments: string[];
  environment?: string;
  page: number;
  hasMore: boolean;
}

export const RUNS_PER_PAGE = 50;

const runsQuery = (environment: string | undefined, page: number) => {
  const q = new URLSearchParams();
  if (environment) q.set('env', environment);
  if (page > 1) q.set('page', String(page));
  const text = q.toString();
  return text ? `?${text}` : '';
};

function runsSection(base: string, list: RunsList): string {
  const filter = list.environments.length > 1 || list.environment
    ? `<form method="get" action="${base}" class="dq-form dq-row dq-filter"><div class="dis-field"><label class="dis-label" for="env">Environment</label><select class="dis-input" id="env" name="env"><option value="">All</option>${
      list.environments.map((e) => `<option value="${escape(e)}"${e === list.environment ? ' selected' : ''}>${escape(e)}</option>`).join('')}</select></div>
<div class="dis-field dq-row__end"><button type="submit" class="dis-btn">Show</button></div></form>`
    : '';
  const rows = list.runs.map((r) => {
    const what = [r.repo && r.commit ? `<span class="dis-mono">${escape(r.repo)}@${escape(r.commit.slice(0, 12))}</span>` : '', r.change ? `<span class="dis-mono">${escape(r.change)}</span>` : '']
      .filter(Boolean).join('<br>');
    return `<tr><td>${outcome(r.status)}</td><td><a href="${base}/e/${encodeURIComponent(r.id)}">${escape(r.scenario ?? r.id)}</a><br><span class="dis-muted dis-mono dq-small">${escape(r.id)}</span></td>
<td>${escape(r.environment)}</td><td>${escape(countsText(r.counts))}</td><td>${what || '—'}</td><td>${escape(r.startedBy ?? '—')}</td><td>${escape(when(r.finishedAt))}<br><span class="dis-muted dq-small">${escape(duration(r.durationMs))}</span></td></tr>`;
  }).join('');
  const table = list.runs.length
    ? `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="Runs"><table class="dis-table"><thead><tr><th scope="col">Outcome</th><th scope="col">Scenario</th><th scope="col">Environment</th><th scope="col">Test cases</th><th scope="col">Commit and change</th><th scope="col">Started by</th><th scope="col">Finished</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : `<p class="dis-muted">${list.environment ? `No runs in ${escape(list.environment)}${list.page > 1 ? ' on this page' : ''}.` : list.page > 1 ? 'No runs on this page.' : 'No runs yet: they appear here once qa test sends them (see Get started).'}</p>`;
  const nav = list.page > 1 || list.hasMore
    ? `<nav class="dq-pager" aria-label="Pages of runs">${list.page > 1 ? `<a class="dis-btn dis-btn--sm" href="${base}${runsQuery(list.environment, list.page - 1)}">Newer runs</a>` : ''}${
      list.hasMore ? `<a class="dis-btn dis-btn--sm" href="${base}${runsQuery(list.environment, list.page + 1)}">Older runs</a>` : ''}</nav>`
    : '';
  return `<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">Runs</h2><span class="dis-muted">newest first${list.page > 1 ? `, page ${list.page}` : ''}</span></div>
<div class="dis-card dis-card--pad-lg">${filter}${table}${nav}</div></section>`;
}

export const STORIES_SHOWN = 100;

/** The stories the project's runs name, each linking to its criteria, and the DI Definition workspace they come from. */
function storiesSection(base: string, v: ProjectView): string {
  const table = v.stories.length
    ? `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="Stories"><table class="dis-table"><thead><tr><th scope="col">Story</th><th scope="col">Runs naming it</th><th scope="col">Latest run</th></tr></thead><tbody>${
      v.stories.map((st) => `<tr><td><a class="dis-mono" href="${base}/s/${encodeURIComponent(st.key)}">${escape(st.key)}</a></td><td>${st.runs}</td><td>${escape(when(st.lastRunAt))}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="dis-muted">No stories yet: a scenario names one with a <code>@KEY</code> or <code>@KEY:AC-n</code> tag.</p>';
  const workspace = `<span class="dis-mono">${escape(v.project.definitionWorkspace)}</span>`;
  const source = v.definition
    ? `<p>Criteria and titles come from DI Definition, workspace ${workspace}.</p>`
    : `<p>DI Definition is not connected to this service: a story shows the criteria its tests name, without their text.</p>`;
  const form = canEdit(v.roles)
    ? `<form method="post" action="${base}/definition" class="dq-form dq-row">${csrfField(v.csrf)}
<div class="dis-field"><label class="dis-label" for="workspace">DI Definition workspace</label><input class="dis-input dis-mono" id="workspace" name="workspace" type="text" required maxlength="40" pattern="[a-z0-9][a-z0-9\\-]{0,39}" value="${escape(v.project.definitionWorkspace)}" aria-describedby="workspace-hint"></div>
<div class="dis-field dq-row__end"><button type="submit" class="dis-btn">Save</button></div></form>
<p class="dis-hint" id="workspace-hint">The id of the workspace in DI Definition that holds these stories; <code>default</code> is its first one.</p>`
    : '';
  return `<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">Stories</h2><span class="dis-muted">named by the runs${v.stories.length >= STORIES_SHOWN ? `, latest ${STORIES_SHOWN}` : ''}</span></div>
<div class="dis-card dis-card--pad-lg">${table}${source}${form}</div></section>`;
}

export interface ProjectView {
  org: string;
  csrf: string;
  roles: string[];
  project: Project;
  tokens: UploadToken[];
  events: ProjectEvent[];
  now: Date;
  /** The service's address, for QA_QUALITY_URL. */
  publicUrl: string;
  /** The suite's issuer, for QA_SUITE_ISSUER (qa login). */
  issuer: string;
  retentionDays: number;
  runs: RunsList;
  /** The stories the runs name, the latest run first. */
  stories: StorySummary[];
  /** Whether DI Definition is connected (DEFINITION_URL); without it a story page shows the tags' results alone. */
  definition: boolean;
  /** A token just created: shown here once and never again. */
  created?: { value: string; label: string; expiresAt: Date };
  problem?: string;
}

/** A project: its runs so far, the upload tokens, what happened, and for an admin its removal. */
export function projectBody(v: ProjectView): string {
  const org = escape(v.org);
  const base = `/o/${org}/p/${escape(v.project.slug)}`;
  const editor = canEdit(v.roles);
  const working = v.tokens.filter((t) => !t.revokedAt && t.expiresAt > v.now).length;
  const created = v.created
    ? `<div class="dis-banner dis-banner--waiting" role="status"><span class="dis-attn__icon dis-attn__icon--waiting">${svg(ICONS.waiting)}</span><div class="dis-banner__text"><div class="dis-banner__title">Copy the token now: it is shown only once</div>
<div>Upload token “${escape(v.created.label)}”, valid until ${escape(day(v.created.expiresAt))}. Set both values where <code>qa test</code> runs (in CI as secrets):</div>
<pre class="dq-secret"><code>QA_QUALITY_URL=${escape(v.publicUrl)}
QA_QUALITY_TOKEN=${escape(v.created.value)}</code></pre></div></div>`
    : '';
  const rows = v.tokens.map((t) => {
    const revoke = editor && !t.revokedAt && t.expiresAt > v.now
      ? `<form method="post" action="${base}/tokens/${t.id}/revoke" class="dq-inline">${csrfField(v.csrf)}<button type="submit" class="dis-btn dis-btn--danger dis-btn--sm" aria-label="Revoke ${escape(t.label)}">Revoke</button></form>`
      : '';
    return `<tr><td>${escape(t.label)}</td><td>${tokenState(t, v.now)}</td><td>${escape(day(t.expiresAt))}</td><td>${t.lastUsedAt ? when(t.lastUsedAt) : 'Never'}</td><td>${escape(t.createdBy)}</td>${editor ? `<td>${revoke}</td>` : ''}</tr>`;
  }).join('');
  const tokenTable = v.tokens.length
    ? `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="Upload tokens"><table class="dis-table"><thead><tr><th scope="col">Label</th><th scope="col">State</th><th scope="col">Expires</th><th scope="col">Last used</th><th scope="col">Created by</th>${editor ? '<th scope="col"><span class="dis-sr">Actions</span></th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>`
    : `<p class="dis-muted">No upload tokens yet.</p>`;
  const tokenForm = editor
    ? `<form method="post" action="${base}/tokens" class="dq-form dq-row">${csrfField(v.csrf)}
<div class="dis-field"><label class="dis-label" for="label">Label</label><input class="dis-input" id="label" name="label" type="text" required maxlength="${MAX_TOKEN_LABEL}" value="CI"></div>
<div class="dis-field"><label class="dis-label" for="days">Valid for</label><select class="dis-input" id="days" name="days">${
      TOKEN_DAYS.map((d) => `<option value="${d}"${d === DEFAULT_TOKEN_DAYS ? ' selected' : ''}>${d} days</option>`).join('')}</select></div>
<div class="dis-field dq-row__end"><button type="submit" class="dis-btn dis-btn--primary">Create token</button></div></form>
<p class="dis-hint">At most ${MAX_ACTIVE_TOKENS} working tokens. A token only sends runs of this project; it cannot read anything.</p>`
    : '';
  const activity = v.events.length
    ? `<ul class="dq-log">${v.events.map((e) => `<li><span class="dis-muted">${escape(when(e.at))}</span> ${escape(e.actor)} ${EVENT_TEXT[e.kind]}${e.subject ? ` <span class="dis-mono">${escape(e.subject)}</span>` : ''}</li>`).join('')}</ul>`
    : '<p class="dis-muted">Nothing yet.</p>';
  const remove = v.roles.includes('admin')
    ? `<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">Delete project</h2><span class="dis-muted">admins only</span></div>
<div class="dis-card dis-card--pad-lg"><p>The project goes with all its runs, reports and upload tokens. This cannot be undone.</p>
<form method="post" action="${base}/delete" class="dq-form">${csrfField(v.csrf)}
<div class="dis-field"><label class="dis-label" for="confirm">Type the project's name to confirm</label><input class="dis-input" id="confirm" name="confirm" type="text" required autocomplete="off"></div>
<div class="dis-actions"><button type="submit" class="dis-btn dis-btn--danger-solid">Delete project</button></div></form></div></section>`
    : '';
  return `<h1 class="dis-h1">${escape(v.project.name)}</h1>
<p class="dis-lead">Project id <span class="dis-mono">${escape(v.project.slug)}</span> · created by ${escape(v.project.createdBy)} on ${escape(day(v.project.createdAt))}</p>
${problemBanner(v.problem)}${created}
${v.project.executions ? `<div class="dq-actions"><a class="dis-btn" href="${base}/trust">Test trust</a></div>` : projectGuide(v, working)}
<div class="dis-cards">
<section class="dis-frame"><div class="dis-card dis-stat"><span class="dis-stat__label">Runs received</span><span class="dis-stat__value">${v.project.executions}</span><span class="dis-stat__note">kept ${v.retentionDays} days; the newest per environment stays</span></div></section>
<section class="dis-frame"><div class="dis-card dis-stat"><span class="dis-stat__label">Last run received</span><span class="dis-stat__value dq-stat-text">${v.project.lastUploadAt ? escape(day(v.project.lastUploadAt)) : 'None yet'}</span><span class="dis-stat__note">${v.project.lastUploadAt ? escape(when(v.project.lastUploadAt)) : 'set up a token below'}</span></div></section>
<section class="dis-frame"><div class="dis-card dis-stat"><span class="dis-stat__label">Working upload tokens</span><span class="dis-stat__value">${working}</span><span class="dis-stat__note">of at most ${MAX_ACTIVE_TOKENS}</span></div></section>
</div>
${runsSection(base, v.runs)}
${storiesSection(base, v)}
<section class="dis-frame" id="upload-tokens"><div class="dis-frame__head"><h2 class="dis-frame__title">Upload tokens</h2><span class="dis-muted">for QA_QUALITY_TOKEN</span></div>
<div class="dis-card dis-card--pad-lg">${tokenTable}${tokenForm}</div></section>
${v.project.executions ? `<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">How runs get here</h2></div>
<div class="dis-card dis-card--pad-lg dq-empty"><ol><li>Set <code>QA_QUALITY_URL=${escape(v.publicUrl)}</code> and <code>QA_QUALITY_TOKEN</code> (an upload token of this project) where <code>qa test</code> runs.</li>
<li>Each finished run then sends its results, its report and its JUnit file here; <code>--no-upload</code> skips one run, <code>qa execution upload &lt;id&gt;</code> sends one again.</li>
<li>Each run's page shows its test cases, the acceptance criteria they cover and its report.</li></ol></div></section>` : ''}
<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">Activity</h2><span class="dis-muted">latest 20</span></div>
<div class="dis-card dis-card--pad-lg">${activity}</div></section>
${remove}`;
}

export interface RunView {
  org: string;
  project: Project;
  run: Run;
  details: RunDetails;
  criteria: CriterionResult[];
  files: { junit: boolean; report: boolean };
}

const caseRow = (base: string) => (c: CaseRow) => `<tr><td>${outcome(c.status)}</td><td>${escape(c.name)}<br><a class="dis-mono dq-small" href="${base}/t/${encodeURIComponent(c.id)}">${escape(c.id)}</a>${
  c.failure ? `<div class="dq-failure"><span class="dis-mono dq-small">${escape(c.failure.classification)}</span> ${escape(c.failure.message)}</div>` : ''}</td><td>${escape(duration(c.durationMs))}</td></tr>`;

/** One run: what was tested, its test cases with their failures, the acceptance criteria they cover, its files. */
export function runBody(v: RunView): string {
  const base = `/o/${escape(v.org)}/p/${escape(v.project.slug)}`;
  const runBase = `${base}/e/${encodeURIComponent(v.run.id)}`;
  const r = v.run;
  const facts: [string, string][] = [
    ['Environment', escape(r.environment)],
    ['Started', escape(when(r.startedAt))],
    ['Finished', escape(when(r.finishedAt))],
    ['Duration', escape(duration(r.durationMs))],
    ['Repository and commit', r.repo && r.commit ? `<span class="dis-mono">${escape(r.repo)}@${escape(r.commit)}</span>` : '—'],
    ['Change', r.change ? `<span class="dis-mono">${escape(r.change)}</span>` : '—'],
    ['Items', r.items.length ? r.items.map((i) => `<span class="dis-mono">${escape(i)}</span>`).join(', ') : '—'],
    ['Started by', escape(r.startedBy ?? '—')],
    ['Received', escape(when(r.uploadedAt))],
    ['Fingerprint', r.fingerprint ? `<span class="dis-mono dq-break">${escape(r.fingerprint)}</span>` : '—'],
  ];
  if (v.details.mocked.length) facts.push(['Answered from mocks', v.details.mocked.map((m) => `<span class="dis-mono">${escape(m)}</span>`).join(', ')]);
  const runFailure = v.details.failure
    ? `<div class="dis-banner dis-banner--problem" role="status"><span class="dis-attn__icon dis-attn__icon--problem">${svg(ICONS.problem)}</span><div class="dis-banner__text"><div class="dis-banner__title">The run itself failed (${escape(v.details.failure.classification)})</div><div>${escape(v.details.failure.message)}</div></div></div>`
    : '';
  const cases = v.details.cases.length
    ? `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="Test cases"><table class="dis-table"><thead><tr><th scope="col">Outcome</th><th scope="col">Test case</th><th scope="col">Duration</th></tr></thead><tbody>${v.details.cases.map(caseRow(base)).join('')}</tbody></table></div>`
    : '<p class="dis-muted">The run has no test cases.</p>';
  const criteria = v.criteria.length
    ? `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="Acceptance criteria"><table class="dis-table"><thead><tr><th scope="col">Story</th><th scope="col">Criterion</th><th scope="col">Test case</th><th scope="col">Outcome</th></tr></thead><tbody>${
      v.criteria.map((c) => `<tr><td><a class="dis-mono" href="${base}/s/${encodeURIComponent(c.storyKey)}">${escape(c.storyKey)}</a></td><td><span class="dis-mono">${escape(c.criterion)}</span></td><td><span class="dis-mono dq-small">${escape(c.testCase)}</span></td><td>${outcome(c.status)}</td></tr>`).join('')}</tbody></table></div>`
    : '<p class="dis-muted">No acceptance criteria: the scenario has no <code>@KEY:AC-n</code> tag.</p>';
  const files = [
    v.files.report ? `<a class="dis-btn dis-btn--primary" href="${runBase}/report.html">Open report</a>` : '',
    `<a class="dis-btn" href="${runBase}/results.json" download>results.json</a>`,
    v.files.junit ? `<a class="dis-btn" href="${runBase}/junit.xml" download>junit.xml</a>` : '',
  ].filter(Boolean).join(' ');
  return `<h1 class="dis-h1 dq-break">${escape(r.scenario ?? r.id)}</h1>
<p class="dis-lead">${outcome(r.status)} <span class="dis-muted">${escape(countsText(r.counts))} · run <span class="dis-mono dq-break">${escape(r.id)}</span></span></p>
${runFailure}
<div class="dq-actions">${files}</div>
<p class="dis-hint">The report is the one qa wrote, shown as it came. Screenshots and other evidence stay where the run ran: their links in the report lead nowhere here.</p>
<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">Run</h2></div>
<div class="dis-card dis-card--pad-lg"><dl class="dq-facts">${facts.map(([k, val]) => `<dt>${k}</dt><dd>${val}</dd>`).join('')}</dl></div></section>
<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">Test cases</h2><span class="dis-muted">${v.details.cases.length}</span></div>
<div class="dis-card dis-card--pad-lg">${cases}</div></section>
<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">Acceptance criteria</h2><span class="dis-muted">from @KEY:AC-n tags</span></div>
<div class="dis-card dis-card--pad-lg">${criteria}</div></section>
<p><a href="${base}">← All runs of ${escape(v.project.name)}</a></p>`;
}

/** A criterion's result in one environment as a pill and the run it comes from. */
function coverageCell(base: string, cell: CoverageCell | undefined): string {
  if (!cell) return pill('neutral', 'No test');
  const state = cell.verdict === 'passed' ? pill('ok', 'Passed') : cell.verdict === 'failed' ? pill('problem', 'Failed') : pill('neutral', 'No test');
  const counts = [cell.passed ? `${cell.passed} passed` : '', cell.failed ? `${cell.failed} failed` : ''].filter(Boolean).join(' · ') || 'all skipped';
  return `${state}<br><a class="dq-small" href="${base}/e/${encodeURIComponent(cell.runId)}">${escape(when(cell.runAt))}</a><br><span class="dis-muted dq-small">${escape(counts)}</span>`;
}

export interface StoryView {
  org: string;
  project: Project;
  key: string;
  /** DI Definition's answer, or null when it is not connected. */
  lookup: StoryLookup | null;
  coverage: StoryCoverage;
  runs: Run[];
}

/** A story: its acceptance criteria and, per environment, the result of the newest run that names each. */
export function storyBody(v: StoryView): string {
  const base = `/o/${escape(v.org)}/p/${escape(v.project.slug)}`;
  const story = v.lookup?.state === 'found' ? v.lookup.story : null;
  const workspace = `<span class="dis-mono">${escape(v.project.definitionWorkspace)}</span>`;
  const note = (title: string, text: string) =>
    `<div class="dis-banner dis-banner--waiting" role="status"><span class="dis-attn__icon dis-attn__icon--waiting">${svg(ICONS.waiting)}</span><div class="dis-banner__text"><div class="dis-banner__title">${title}</div><div>${text}</div></div></div>`;
  const banner = !v.lookup
    ? note('Criteria from the tests only', 'DI Definition is not connected to this service, so the criteria below are those the tests name, without their text.')
    : v.lookup.state === 'unknown'
      ? note('Not found in DI Definition', `DI Definition has no ${escape(v.key)} in workspace ${workspace} of ${escape(v.org)}. The criteria below are those the tests name; an editor can choose another workspace on the project's page.`)
      : v.lookup.state === 'unavailable'
        ? note('DI Definition cannot be reached', 'The criteria below are those the tests name, without their text. Open the page again in a minute.')
        : v.lookup.state === 'refused'
          ? note("DI Definition refused the organization's token", `The criteria below are those the tests name, without their text. An admin of ${escape(v.org)} makes a new criteria token in DI Definition and stores it on <a href="/o/${escape(v.org)}#definition">the organization's page</a>.`)
          : '';
  const envs = v.coverage.environments;
  const head = `<tr><th scope="col">Criterion</th>${envs.map((e) => `<th scope="col">${escape(e)}</th>`).join('')}</tr>`;
  const rows = v.coverage.rows.map((r) => {
    const label = `<span class="dis-mono">${escape(r.id)}</span>${r.known === false ? ` ${pill('waiting', 'Unknown criterion')}` : ''}${r.text ? `<div class="dq-criterion">${escape(r.text)}</div>` : ''}`;
    return `<tr><th scope="row" class="dq-rowhead">${label}</th>${envs.map((e) => `<td>${coverageCell(base, r.cells[e])}</td>`).join('')}</tr>`;
  }).join('');
  const table = !v.coverage.rows.length
    ? `<p class="dis-muted">${story ? 'DI Definition lists no acceptance criteria for this story, and no' : 'No'} scenario names a criterion of it with a <code>@${escape(v.key)}:AC-n</code> tag.</p>`
    : !envs.length
      ? `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="Acceptance criteria"><table class="dis-table"><thead><tr><th scope="col">Criterion</th><th scope="col">Result</th></tr></thead><tbody>${
        v.coverage.rows.map((r) => `<tr><th scope="row" class="dq-rowhead"><span class="dis-mono">${escape(r.id)}</span>${r.text ? `<div class="dq-criterion">${escape(r.text)}</div>` : ''}</th><td>${pill('neutral', 'No test')}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="Acceptance criteria"><table class="dis-table"><thead>${head}</thead><tbody>${rows}</tbody></table></div>`;
  const runRows = v.runs.map((r) => `<tr><td>${outcome(r.status)}</td><td><a href="${base}/e/${encodeURIComponent(r.id)}">${escape(r.scenario ?? r.id)}</a></td><td>${escape(r.environment)}</td><td>${escape(when(r.finishedAt ?? r.uploadedAt))}</td></tr>`).join('');
  const runs = v.runs.length
    ? `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="Runs naming the story"><table class="dis-table"><thead><tr><th scope="col">Outcome</th><th scope="col">Scenario</th><th scope="col">Environment</th><th scope="col">Finished</th></tr></thead><tbody>${runRows}</tbody></table></div>`
    : '<p class="dis-muted">No run names this story.</p>';
  const open = story?.url ? ` · <a href="${escape(story.url)}" rel="noopener noreferrer">Open in DI Definition</a>` : '';
  return `<h1 class="dis-h1 dq-break">${escape(story?.title ?? v.key)}</h1>
<p class="dis-lead"><span class="dis-mono">${escape(v.key)}</span>${story ? ` · ${escape(story.type)}` : ''}${open}</p>
${banner}
<p class="dis-hint">Each result comes from the newest run in that environment whose scenario names the criterion: Passed when all its counted test cases passed, Failed when one failed. Skipped test cases do not count.</p>
<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">Acceptance criteria</h2><span class="dis-muted">${story ? 'from DI Definition and @KEY:AC-n tags' : 'from @KEY:AC-n tags'}</span></div>
<div class="dis-card dis-card--pad-lg">${table}</div></section>
<section class="dis-frame"><div class="dis-frame__head"><h2 class="dis-frame__title">Runs naming ${escape(v.key)}</h2><span class="dis-muted">latest 20</span></div>
<div class="dis-card dis-card--pad-lg">${runs}</div></section>
<p><a href="${base}">← All runs of ${escape(v.project.name)}</a></p>`;
}

const short = (text: string, n = 12) => escape(text.length > n ? text.slice(0, n) : text);
const percent = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : '—');
const scroll = (label: string, headRow: string, rows: string) =>
  `<div class="dis-scroll dq-scroll" tabindex="0" role="region" aria-label="${label}"><table class="dis-table"><thead><tr>${headRow}</tr></thead><tbody>${rows}</tbody></table></div>`;
const th = (labels: string[]) => labels.map((l) => `<th scope="col">${l}</th>`).join('');
const frame = (title: string, note: string, inner: string, id = '') =>
  `<section class="dis-frame"${id ? ` id="${id}"` : ''}><div class="dis-frame__head"><h2 class="dis-frame__title">${title}</h2>${note ? `<span class="dis-muted">${note}</span>` : ''}</div>
<div class="dis-card dis-card--pad-lg">${inner}</div></section>`;
const runLink = (base: string, runId: string, at: Date) => `<a href="${base}/e/${encodeURIComponent(runId)}">${escape(when(at))}</a>`;
const caseLink = (base: string, testCase: string) => `<a class="dis-mono dq-break" href="${base}/t/${encodeURIComponent(testCase)}">${escape(testCase)}</a>`;
const failureText = (f: { status: string; classification: string | null }) => `${outcome(f.status)}${f.classification && (f.status === 'failed' || f.status === 'error') ? ` <span class="dis-mono dq-small">${escape(f.classification)}</span>` : ''}`;

/** The evidence of a flaky mark: the two runs, on the same commit and steps, one passing and one failing. */
function flakyRows(base: string, flaky: FlakyCase[], withCase: boolean): string {
  return flaky.map((f) => `<tr>${withCase ? `<td>${caseLink(base, f.testCase)}</td>` : ''}<td>${escape(f.environment)}</td><td><span class="dis-mono" title="${escape(f.commit)}">${short(f.commit)}</span></td>
<td>${outcome('passed')}<br>${runLink(base, f.passed.runId, f.passed.at)}</td><td>${failureText(f.failed)}<br>${runLink(base, f.failed.runId, f.failed.at)}</td></tr>`).join('');
}

export interface TrustView {
  org: string;
  csrf: string;
  roles: string[];
  project: Project;
  figures: TrustFigures[];
  flaky: FlakyCase[];
  /** Proposals nobody ignored. */
  proposals: WasteProposal[];
  /** Ignored proposals, each with the proposal it still is, or null when the rule no longer proposes it. */
  ignored: { ignore: TrustIgnore; proposal: WasteProposal | null }[];
  slowest: SlowCase[];
  problem?: string;
}

const proposalText = (base: string, p: WasteProposal) => p.kind === 'always_cancelled'
  ? `${caseLink(base, p.testCase)}<div class="dis-muted dq-small">Cancelled in all ${p.runs} of its runs: it never reached a result.</div>`
  : `${p.testCases.map((t) => caseLink(base, t)).join('<br>')}<div class="dis-muted dq-small">The same steps and parameters under ${p.testCases.length} names (steps <span class="dis-mono" title="${escape(p.stepsHash)}">${short(p.stepsHash, 19)}</span>).</div>`;
const ignoredSubject = (base: string, i: TrustIgnore) => i.kind === 'always_cancelled'
  ? caseLink(base, i.subject)
  : `<span class="dis-mono dq-break">${escape(i.subject)}</span><div class="dis-muted dq-small">test cases with these steps</div>`;

/** A project's test trust over the window: figures per environment, flaky test cases with evidence, proposals, cost. */
export function trustBody(v: TrustView): string {
  const base = `/o/${escape(v.org)}/p/${escape(v.project.slug)}`;
  const editor = canEdit(v.roles);
  const figureRows = v.figures.map((f) => `<tr><th scope="row" class="dq-rowhead"><a href="${base}?env=${encodeURIComponent(f.environment)}">${escape(f.environment)}</a></th><td>${f.runs}</td>
<td>${f.reliableRuns} <span class="dis-muted">(${percent(f.reliableRuns, f.runs)})</span></td><td>${f.flakyCases ? pill('waiting', String(f.flakyCases)) : '0'}</td>
<td>${f.failuresByClass.length ? f.failuresByClass.map((c) => `<span class="dis-mono dq-small">${escape(c.classification)}</span> ${c.count}`).join('<br>') : '—'}</td>
<td>${f.cancelledCases} <span class="dis-muted">of ${f.cases} (${percent(f.cancelledCases, f.cases)})</span></td></tr>`).join('');
  const figures = v.figures.length
    ? scroll('Figures by environment', th(['Environment', 'Runs', 'Reliable results', 'Flaky test cases', 'Failures by class', 'Cancelled test cases']), figureRows)
    : `<p class="dis-muted">No runs in the last ${TRUST_WINDOW_DAYS} days.</p>`;
  const flaky = v.flaky.length
    ? scroll('Flaky test cases', th(['Test case', 'Environment', 'Commit', 'Passed', 'Failed']), flakyRows(base, v.flaky, true))
    : `<p class="dis-muted">No test case both passed and failed on the same commit, environment and steps in the last ${TRUST_WINDOW_DAYS} days.</p>`;
  const reasonField = (id: string) => `<div class="dis-field"><label class="dis-label" for="${id}">Reason</label><input class="dis-input" id="${id}" name="reason" type="text" required maxlength="${MAX_IGNORE_REASON}"></div>`;
  const proposalRows = v.proposals.map((p, i) => `<tr><td>${p.kind === 'always_cancelled' ? 'Never reaches a result' : 'Duplicate'}</td><td>${proposalText(base, p)}</td>${editor
    ? `<td><form method="post" action="${base}/trust/ignore" class="dq-form dq-row">${csrfField(v.csrf)}<input type="hidden" name="kind" value="${p.kind}"><input type="hidden" name="subject" value="${escape(proposalSubject(p))}">
${reasonField(`reason-${i}`)}<div class="dis-field dq-row__end"><button type="submit" class="dis-btn dis-btn--sm">Ignore</button></div></form></td>` : ''}</tr>`).join('');
  const proposals = v.proposals.length
    ? scroll('Proposals', th(['Rule', 'Test cases', ...(editor ? ['<span class="dis-sr">Ignore</span>'] : [])]), proposalRows)
    : '<p class="dis-muted">No proposals: no test case was cancelled in all of at least 5 runs, and no two test cases share their steps.</p>';
  const ignoredRows = v.ignored.map(({ ignore: i, proposal }) => `<tr><td>${ignoredSubject(base, i)}${proposal ? '' : `<div class="dis-muted dq-small">No longer proposed.</div>`}</td><td>${escape(i.reason)}</td><td>${escape(i.ignoredBy)}<br><span class="dis-muted dq-small">${escape(when(i.ignoredAt))}</span></td>${editor
    ? `<td><form method="post" action="${base}/trust/restore" class="dq-inline">${csrfField(v.csrf)}<input type="hidden" name="kind" value="${i.kind}"><input type="hidden" name="subject" value="${escape(i.subject)}"><button type="submit" class="dis-btn dis-btn--sm">List again</button></form></td>` : ''}</tr>`).join('');
  const ignored = v.ignored.length
    ? frame('Ignored proposals', String(v.ignored.length), scroll('Ignored proposals', th(['Proposal', 'Reason', 'Ignored by', ...(editor ? ['<span class="dis-sr">Actions</span>'] : [])]), ignoredRows))
    : '';
  const slowest = v.slowest.length
    ? scroll('Slowest test cases that never failed', th(['Test case', 'Runs', 'Median duration']), v.slowest.map((c) => `<tr><td>${caseLink(base, c.testCase)}</td><td>${c.runs}</td><td>${escape(duration(c.medianMs))}</td></tr>`).join(''))
    : '<p class="dis-muted">No test case passed with a known duration in the window.</p>';
  return `<h1 class="dis-h1">Test trust</h1>
<p class="dis-lead">${escape(v.project.name)} · runs of the last ${TRUST_WINDOW_DAYS} days · figures, not a score</p>
${problemBanner(v.problem)}
<p class="dis-hint">Each figure comes from the runs behind it, per environment; nothing here measures people. A test case is flaky when, with the same steps, it both passed and failed on the same commit in the same environment; a failure classed <code>environment_error</code> or <code>dependency_error</code> does not count, and a run without a commit proves nothing.</p>
${frame('By environment', 'reliable: passed, or failed with a failure the environment is not to blame for', figures)}
${frame('Flaky test cases', `${v.flaky.length}`, flaky)}
${frame('Proposals: tests that may be redundant', 'proposals only: DI Quality never disables or removes a test', proposals, 'proposals')}
${ignored}
${frame('Slowest test cases that never failed', 'cost, not a verdict: never failing does not prove a test is not needed', slowest)}
<p><a href="${base}">← All runs of ${escape(v.project.name)}</a></p>`;
}

export const CASE_RUNS_SHOWN = 50;

export interface TestCaseView {
  org: string;
  project: Project;
  testCase: string;
  now: Date;
  /** The test case in the runs still kept, newest first. */
  observations: CaseObservation[];
  flaky: FlakyCase[];
}

/** One test case over the runs still kept: what it gave, where and on which commit, and its flaky marks with evidence. */
export function testCaseBody(v: TestCaseView): string {
  const base = `/o/${escape(v.org)}/p/${escape(v.project.slug)}`;
  const since = new Date(v.now.getTime() - TRUST_WINDOW_DAYS * 86_400_000);
  const recent = v.observations.filter((o) => o.uploadedAt >= since);
  const count = (pick: (o: CaseObservation) => boolean) => recent.filter(pick).length;
  const lastFailure = v.observations.find((o) => o.status === 'failed' || o.status === 'error');
  const stat = (label: string, value: string, note: string, text = false) =>
    `<section class="dis-frame"><div class="dis-card dis-stat"><span class="dis-stat__label">${label}</span><span class="dis-stat__value${text ? ' dq-stat-text' : ''}">${value}</span><span class="dis-stat__note">${note}</span></div></section>`;
  const flaky = v.flaky.length
    ? `<div class="dis-banner dis-banner--waiting" role="status"><span class="dis-attn__icon dis-attn__icon--waiting">${svg(ICONS.waiting)}</span><div class="dis-banner__text"><div class="dis-banner__title">Flaky in ${v.flaky.map((f) => escape(f.environment)).join(', ')}</div><div>It both passed and failed on the same commit with the same steps; the runs are below.</div></div></div>
${scroll('Flaky marks', th(['Environment', 'Commit', 'Passed', 'Failed']), flakyRows(base, v.flaky, false))}`
    : `<p class="dis-muted">Not flaky: in the last ${TRUST_WINDOW_DAYS} days it never both passed and failed on the same commit, environment and steps.</p>`;
  const rows = v.observations.slice(0, CASE_RUNS_SHOWN).map((o) => `<tr><td>${failureText(o)}</td><td>${escape(o.environment)}</td><td>${o.commit ? `<span class="dis-mono" title="${escape(o.commit)}">${short(o.commit)}</span>` : '—'}</td>
<td>${o.stepsHash ? `<span class="dis-mono" title="${escape(o.stepsHash)}">${short(o.stepsHash, 19)}</span>` : '—'}</td><td>${escape(duration(o.durationMs))}</td><td>${runLink(base, o.runId, o.uploadedAt)}</td></tr>`).join('');
  const runs = v.observations.length
    ? scroll('Runs of the test case', th(['Result', 'Environment', 'Commit', 'Steps', 'Duration', 'Run']), rows)
    : '<p class="dis-muted">No run still kept has this test case.</p>';
  return `<h1 class="dis-h1 dq-break">${escape(v.testCase)}</h1>
<p class="dis-lead">Test case of ${escape(v.project.name)} · <a href="${base}/trust">Test trust</a></p>
<div class="dis-cards">
${stat('Runs', String(recent.length), `last ${TRUST_WINDOW_DAYS} days`)}
${stat('Passed', String(count((o) => o.status === 'passed')), `failed ${count((o) => o.status === 'failed' || o.status === 'error')} · cancelled ${count((o) => o.status === 'cancelled')}`)}
${stat('Last failure', lastFailure ? escape(day(lastFailure.uploadedAt)) : 'None', lastFailure ? `${escape(lastFailure.classification ?? lastFailure.status)} · <a href="${base}/e/${encodeURIComponent(lastFailure.runId)}">the run</a>` : 'in the runs still kept', true)}
</div>
${frame('Flaky', '', flaky)}
${frame('Runs', `newest first${v.observations.length > CASE_RUNS_SHOWN ? `, latest ${CASE_RUNS_SHOWN}` : ''}`, runs)}
<p><a href="${base}/trust">← Test trust of ${escape(v.project.name)}</a></p>`;
}

function solo(title: string, inner: string): string {
  return `${head(title)}<body class="dis-app"><main class="dis-solo dq-solo"><div class="dis-pop"><div class="dis-card dis-card--pad-lg">${inner}</div></div></main></body></html>`;
}

const brand = `<div class="dq-brand">${appTile(APP_ID, APP_NAME, ' dis-mark-tile--lg')}<span class="dis-sidebar__app-text"><span class="dis-sidebar__app-name">${APP_NAME}</span><span class="dis-sidebar__app-code">DI Suite</span></span></div>`;

/** The page a person without a session sees: one way in, the suite's sign-in. */
export function signInPage(): string {
  return solo(`Sign in · ${APP_NAME}`, `${brand}<h1>Sign in to DI Quality</h1>
<p class="dis-muted">Test results and reports of your organization's projects. Sign in with your suite account.</p>
<p><a class="dis-btn dis-btn--primary" href="/login">Sign in with the suite</a></p>`);
}

/**
 * The answer at an address of another of the person's organizations: the switch, nothing of what is there. `next` is
 * the page asked for, opened after the switch; null for a form, which is not sent again.
 */
export function switchPage(v: { csrf: string; current: string; org: string; next: string | null }): string {
  const org = escape(v.org);
  return solo(`Switch organization · ${APP_NAME}`, `${brand}<h1>This page belongs to ${org}</h1>
<p>You are working in <strong>${escape(v.current)}</strong>.${v.next === null ? ' Nothing was changed.' : ''}</p>
<form method="post" action="/organization">${csrfField(v.csrf)}<input type="hidden" name="organization" value="${org}">${v.next === null ? '' : `<input type="hidden" name="next" value="${escape(v.next)}">`}
<div class="dis-actions"><button type="submit" class="dis-btn dis-btn--primary">Switch to ${org}</button><a class="dis-btn" href="/o/${escape(v.current)}">Stay in ${escape(v.current)}</a></div></form>`);
}

/** A refusal page; `trustedHtml` only for fixed messages written here (never for values from outside). */
export function refusal(message: string, trustedHtml = false): string {
  return solo(APP_NAME, `${brand}<p>${pill('problem', 'Refused')}</p><p>${trustedHtml ? message : escape(message)}</p>`);
}
