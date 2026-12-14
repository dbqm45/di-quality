import { ICON_SHAPES, STYLESHEET, markOf } from './assets.ts';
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
<title>${escape(title)}</title><link rel="stylesheet" href="${STYLESHEET}"></head>`;

/** The highest of DI Quality's roles in a list, as a word for the sidebar. */
export const roleLabel = (roles: string[]): string => {
  const top = [...ROLES].reverse().find((r) => roles.includes(r));
  return top ? top[0]!.toUpperCase() + top.slice(1) : 'Member';
};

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
  return `<details class="dis-menu-pop"><summary class="dis-iconbtn" aria-label="DI Suite applications" title="DI Suite applications">${svg(ICONS.grid)}</summary>
<div class="dis-switcher"><div class="dis-switcher__head"><span class="dis-switcher__title">DI Suite</span></div>
<div class="dis-switcher__card"><div class="dis-switcher__label">Applications</div><div class="dis-switcher__grid">${tiles.join('')}</div></div>${foot}</div></details>`;
}

export interface PageContext {
  session: Session;
  org: string;
  section: 'projects';
  apps: SuiteAppsList | null;
}

const NAV: [PageContext['section'], string][] = [['projects', 'Projects']];

/** A page in the suite's shell: the sidebar (application, organization, menu, the person), the top bar and the content. */
export function page(ctx: PageContext, body: string): string {
  const org = escape(ctx.org);
  const here = NAV.find(([s]) => s === ctx.section)?.[1] ?? '';
  const links = NAV.map(([section, label]) =>
    `<a class="dis-snav${section === ctx.section ? ' is-active" aria-current="page' : ''}" href="/o/${org}">${svg(ICONS[section])}<span class="dis-snav__label">${label}</span></a>`).join('');
  const wsInner = `<span class="dis-mark-tile dis-mark-tile--sm" aria-hidden="true">${escape(initials(ctx.org))}</span><span class="dis-ws__text"><span class="dis-ws__name">${org}</span><span class="dis-ws__org">Organization</span></span>`;
  const others = Object.keys(ctx.session.roles).filter((o) => o !== ctx.org).sort();
  const ws = others.length
    ? `<details class="dis-menu-pop"><summary class="dis-ws">${wsInner}${svg(ICONS.chevron, 16)}</summary><div class="dis-pop"><div class="dis-pop__card">${
      others.map((o) => `<a class="dis-snav" href="/o/${escape(o)}"><span class="dis-mark-tile dis-mark-tile--sm" aria-hidden="true">${escape(initials(o))}</span><span class="dis-snav__label">${escape(o)}</span></a>`).join('')}</div></div></details>`
    : `<div class="dis-ws">${wsInner}</div>`;
  // On a phone the menu folds under a Menu button: a checkbox and its label, no script (dis-menu in components.css).
  return `${head(`${here} · ${ctx.org} · ${APP_NAME}`)}<body class="dis-app"><div class="dis-shell">
<aside class="dis-sidebar">
<input type="checkbox" id="dq-menu" class="dis-menu-toggle">
<div class="dis-sidebar__app">${appTile(APP_ID, APP_NAME)}<span class="dis-sidebar__app-text"><span class="dis-sidebar__app-name">${APP_NAME}</span><span class="dis-sidebar__app-code">DI Suite</span></span><label for="dq-menu" class="dis-iconbtn dis-menu-button" title="Menu">${svg(ICONS.menu)}<span class="dis-sr">Menu</span></label></div>
<div class="dis-menu">
${ws}
<nav class="dis-sidebar__group" aria-label="Quality">${links}</nav>
<div class="dis-sidebar__spacer"></div>
<div class="dis-sidebar__user"><span class="dis-avatar dis-avatar--me" aria-hidden="true">${escape(initials(ctx.session.name))}</span><span class="dis-sidebar__user-text"><span class="dis-sidebar__user-name">${escape(ctx.session.name)}</span><span class="dis-sidebar__user-role">${roleLabel(ctx.session.roles[ctx.org] ?? [])}</span></span>
<form class="dq-inline" method="post" action="/logout"><input type="hidden" name="csrf" value="${escape(ctx.session.csrf)}"><button type="submit" class="dis-btn dis-btn--ghost dis-btn--sm">Sign out</button></form></div>
</div>
</aside>
<main class="dis-main"><div class="dis-page">
<header class="dis-topbar"><nav class="dis-crumbs" aria-label="Breadcrumb">${APP_NAME}<span class="dis-crumbs__sep">/</span>${org}<span class="dis-crumbs__sep">/</span><span class="dis-crumbs__here" aria-current="page">${here}</span></nav>
<div class="dis-topbar__right">${appSwitcher(ctx.apps)}</div></header>
<div class="dis-content dq-content">${body}</div></div></main></div></body></html>`;
}

/**
 * The projects of an organization. Q1 has none yet: the page says what will appear here and how results get here
 * (docs/plan-quality-service.pl.md in dbqm45/qa-platform, steps Q2 and Q3).
 */
export function projectsBody(org: string): string {
  return `<h1 class="dis-h1">Projects</h1>
<p class="dis-lead">The test runs of ${escape(org)}: each project's latest results, their report and the acceptance criteria they cover.</p>
<div class="dis-frame"><div class="dis-card dis-card--pad-lg dq-empty" data-state="empty">
<p>${pill('neutral', 'No projects yet')}</p>
<p>A project appears here once results of <code>qa test</code> are sent to DI Quality. That comes next:</p>
<ol><li>An admin of ${escape(org)} creates a project here and gets its upload token.</li>
<li>The team sets <code>QA_QUALITY_URL</code> and <code>QA_QUALITY_TOKEN</code> where <code>qa test</code> runs; each run then sends its results and report.</li></ol>
</div></div>`;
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

/** A refusal page; `trustedHtml` only for fixed messages written here (never for values from outside). */
export function refusal(message: string, trustedHtml = false): string {
  return solo(APP_NAME, `${brand}<p>${pill('problem', 'Refused')}</p><p>${trustedHtml ? message : escape(message)}</p>`);
}
