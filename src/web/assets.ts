import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';

/**
 * DI Quality's stylesheet, fonts and marks. src/web/design/ is the pinned copy of the suite's look (dbqm45/di-contract
 * design/, tools/design-pin.json): its tokens.css and components.css (the shared dis-* classes), then
 * src/web/assets/quality.css (this service's own few rules), are served as one file whose name carries a hash of its
 * content, so it may be cached for good. Inter and the applications' marks are served from here too (no outside address
 * in the CSP); the shared icons are put inline by pages.ts.
 */
export interface Asset {
  type: string;
  body: Buffer;
}

const read = (path: string) => readFileSync(new URL(path, import.meta.url));

/** The marks in the pinned design/marks/: the file name is the client id of an application, or `suite`. */
export const MARKS: readonly string[] = readdirSync(new URL('./design/marks/', import.meta.url))
  .filter((f) => f.endsWith('.svg'))
  .map((f) => f.slice(0, -'.svg'.length))
  .sort();

/** The address of an application's mark, or null when the design has none for it (the tile then shows initials). */
export const markOf = (clientId: string): string | null => (MARKS.includes(clientId) ? `/assets/mark-${clientId}.svg` : null);

export type SharedIcon = 'ok' | 'progress' | 'waiting' | 'problem' | 'neutral' | 'menu' | 'chevron' | 'grid';
const SHARED_ICONS: SharedIcon[] = ['ok', 'progress', 'waiting', 'problem', 'neutral', 'menu', 'chevron', 'grid'];

/** What stands inside the <svg> of each shared icon (design/icons/, only shapes with geometry, checked in di-contract). */
export const ICON_SHAPES = Object.fromEntries(SHARED_ICONS.map((name) => {
  const text = read(`./design/icons/${name}.svg`).toString('utf8');
  return [name, text.slice(text.indexOf('>') + 1, text.lastIndexOf('</svg>'))];
})) as Record<SharedIcon, string>;

export function webAssets(): { stylesheet: string; assets: Map<string, Asset> } {
  const css = Buffer.concat([read('./design/tokens.css'), Buffer.from('\n'), read('./design/components.css'), Buffer.from('\n'), read('./assets/quality.css')]);
  const stylesheet = `quality-${createHash('sha256').update(css).digest('hex').slice(0, 12)}.css`;
  const assets = new Map<string, Asset>([
    [stylesheet, { type: 'text/css; charset=utf-8', body: css }],
    ['inter-latin.woff2', { type: 'font/woff2', body: read('./design/fonts/inter-latin.woff2') }],
    ['inter-latin-ext.woff2', { type: 'font/woff2', body: read('./design/fonts/inter-latin-ext.woff2') }],
    ...MARKS.map((id): [string, Asset] => [`mark-${id}.svg`, { type: 'image/svg+xml', body: read(`./design/marks/${id}.svg`) }]),
  ]);
  return { stylesheet: `/assets/${stylesheet}`, assets };
}

/** Read once at start: the files ship with the image and do not change while it runs. */
export const WEB_ASSETS = webAssets();
export const STYLESHEET = WEB_ASSETS.stylesheet;
