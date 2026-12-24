import type { SpecBundle } from '@canonspec/shared';

// Pure, DB-free half of the export (see build-html.ts for the half that reads Prisma/disk) --
// kept in its own module with no transitive import of @/lib/prisma so the self-containment
// test (__tests__/self-contained.test.ts) can exercise it without a live Postgres instance.
// Never reimplement rendering elsewhere -- same viewer engine as the app, see phase-06 Risk
// Assessment ("Viewer drift giữa app và export").
// Attribute-context escape (bundle.lang is interpolated inside a double-quoted attribute
// below). The caller (build-html.ts / the export route) is expected to only ever pass a
// validated UiLocale, but this function has no way to enforce that itself -- escaping here is
// defense in depth, not the only guard against attribute-breakout.
function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

// Text-context escape, for the nav labels below. Screen names come from user input and reach
// this file raw, so they get escaped here rather than at each call site.
function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export interface ExportNavLink {
  /** Relative href inside the export bundle, e.g. './Ad_CL_002.html'. */
  href: string;
  /** Raw screen name -- escaped here, never pre-escaped by the caller. */
  label: string;
}

/**
 * Page chrome for a screen that ships as part of a project-wide export bundle, linking back
 * to index.html and to the neighbouring screens. Omitted entirely for the single-screen
 * export, which stays byte-identical to what it was before this existed.
 *
 * Every label is passed in rather than built here: this module is pure and has no access to
 * next-intl, so the route that knows the request locale owns the wording.
 */
export interface ExportNav {
  indexHref: string;
  indexLabel: string;
  prev?: ExportNavLink;
  next?: ExportNavLink;
  /** Optional "Screen 2 / 12"-style position hint, already formatted by the caller. */
  position?: string;
  /** The business flows this screen is a step of, each linking its page under flows/. Labels
   * are raw ("FL-01 Order — 2/5") and escaped here. Empty or absent renders no block. */
  flows?: ExportNavLink[];
  /** Heading of the flows block ("In flows"); only read when `flows` is non-empty. */
  flowsLabel?: string;
}

// Colors duplicated by value from packages/viewer/src/styles.ts rather than shared through a
// token file -- same reason the viewer duplicates the app's palette: the export must render
// correctly with zero host CSS.
//
// The page itself has to be styled, not just the widget on it. Left alone, the document gets
// the UA defaults -- transparent (so, white) background, black text, an 8px margin -- and the
// dark viewer ends up as an island floating on a white sheet with a white border around it.
// `color-scheme: dark` also has to be declared here, on :root: the viewer sets it on .sv-root,
// which covers everything inside the widget and nothing outside it.
//
// Dark-only, matching the app: an export is usually looked at right after being shown on
// screen, and following the reader's OS instead would make the same file look like a different
// product depending on who opened it.
const PAGE_CSS = `<style>
:root{color-scheme:dark}
body{margin:0;padding:16px;background:#09090b;color:#f4f4f5;font:14px/1.5 -apple-system,"Segoe UI",Roboto,sans-serif}
@media print{body{padding:0;background:#fff;color:#18181b}}
</style>
`;

// Scoped under .sv-export-nav so this block cannot leak into the viewer, which deliberately
// scopes its own CSS under .sv-root.
const NAV_CSS = `<style>
.sv-export-nav{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin:0 0 12px;padding:8px 12px;border:1px solid #3f3f46;border-radius:8px;background:#111114;color:#f4f4f5;font:14px/1.4 -apple-system,"Segoe UI",Roboto,sans-serif}
.sv-export-nav a{color:#34d399;text-decoration:none}
.sv-export-nav a:hover{text-decoration:underline}
.sv-export-nav-pos{color:#a1a1aa;font-size:13px}
.sv-export-nav-steps{margin-left:auto;display:flex;flex-wrap:wrap;gap:12px}
.sv-export-nav-flows{flex-basis:100%;display:flex;flex-wrap:wrap;gap:4px 14px;font-size:13px}
.sv-export-nav-flows-label{color:#a1a1aa}
@media print{.sv-export-nav{background:#fff;border-color:#d4d4d8;color:#18181b}.sv-export-nav a{color:#047857}.sv-export-nav-pos,.sv-export-nav-flows-label{color:#52525b}}
</style>
`;

// In normal flow above #root, NOT a fixed overlay. Two reasons, both checked rather than
// assumed (see __tests__/nav-renderer.test.ts): the viewer measures its own stage element and
// expresses every hotspot as a CSS percentage of it, so the stage's own size MAY depend on the
// viewport (--sv-stage-h is vh-based, as is the table pane's max-height) but must never depend
// on page chrome above #root -- nav placed here in normal flow cannot become that chrome -- and
// the viewer's toolbar runs along the top of .sv-root with the language switch at its right
// end, which an overlay pinned to a top corner would cover.
function renderNav(nav: ExportNav): string {
  const parts = [`<a class="sv-export-nav-index" href="${escapeAttr(nav.indexHref)}">&larr; ${escapeText(nav.indexLabel)}</a>`];
  if (nav.position) {
    parts.push(`<span class="sv-export-nav-pos">${escapeText(nav.position)}</span>`);
  }
  const steps: string[] = [];
  if (nav.prev) {
    steps.push(`<a class="sv-export-nav-prev" href="${escapeAttr(nav.prev.href)}">&larr; ${escapeText(nav.prev.label)}</a>`);
  }
  if (nav.next) {
    steps.push(`<a class="sv-export-nav-next" href="${escapeAttr(nav.next.href)}">${escapeText(nav.next.label)} &rarr;</a>`);
  }
  if (steps.length > 0) {
    parts.push(`<span class="sv-export-nav-steps">${steps.join('')}</span>`);
  }
  if (nav.flows && nav.flows.length > 0) {
    const links = nav.flows.map((f) => `<a class="sv-export-nav-flow" href="${escapeAttr(f.href)}">${escapeText(f.label)}</a>`).join('');
    parts.push(`<div class="sv-export-nav-flows"><span class="sv-export-nav-flows-label">${escapeText(nav.flowsLabel ?? '')}</span>${links}</div>`);
  }
  return `<nav class="sv-export-nav">${parts.join('')}</nav>\n`;
}

/** Optional additions to a screen page. Without them the document is byte-identical to before. */
export interface ExportExtras {
  /** Already formatted text (CR code and title filled in) -- escaped here, never pre-escaped. */
  changeRequestBanner?: string;
  /** Acceptance criteria listed after the viewer. No rows renders nothing. */
  acceptanceCriteria?: ExportAcSection;
}

export interface ExportAcSection {
  heading: string;
  labels: { given: string; when: string; then: string; targets: string };
  rows: {
    code: string;
    /** Already rendered (customer-audience spec Markdown), so not escaped here. */
    givenHtml: string;
    whenHtml: string;
    thenHtml: string;
    /** Target item codes, escaped here. */
    targets: string[];
  }[];
}

const AC_CSS = `<style>
.sv-export-ac{margin:16px 0 0;padding:12px 16px;border:1px solid #3f3f46;border-radius:8px;background:#111114;color:#f4f4f5;font:14px/1.5 -apple-system,"Segoe UI",Roboto,sans-serif}
.sv-export-ac h2{margin:0 0 8px;font-size:16px}
.sv-export-ac-row{padding:10px 0;border-top:1px solid #27272a}
.sv-export-ac-code{font-weight:600;color:#34d399}
.sv-export-ac-row p{margin:2px 0}
.sv-export-ac-label{color:#a1a1aa;font-size:12px;text-transform:uppercase;letter-spacing:.04em;margin-top:6px}
.sv-export-ac-meta{margin-top:6px;color:#a1a1aa;font-size:13px}
.sv-export-ac .md-table,.sv-export-ac .md-code{overflow-x:auto;margin:4px 0}
.sv-export-ac table{border-collapse:collapse;font-size:13px}
.sv-export-ac th,.sv-export-ac td{padding:4px 8px;border:1px solid #3f3f46;text-align:left;vertical-align:top}
@media print{.sv-export-ac{background:#fff;border-color:#d4d4d8;color:#18181b}.sv-export-ac-row{border-color:#e4e4e7}.sv-export-ac th,.sv-export-ac td{border-color:#d4d4d8}.sv-export-ac-code{color:#047857}.sv-export-ac-label,.sv-export-ac-meta{color:#52525b}}
</style>
`;

function renderAcSection(section: ExportAcSection): string {
  const l = section.labels;
  const rows = section.rows
    .map((r) => {
      const part = (label: string, html: string) => `<div class="sv-export-ac-label">${escapeText(label)}</div>${html}`;
      const meta: string[] = [];
      if (r.targets.length > 0) meta.push(`${escapeText(l.targets)}: ${r.targets.map(escapeText).join(', ')}`);
      return `<div class="sv-export-ac-row"><div class="sv-export-ac-code">${escapeText(r.code)}</div>${part(l.given, r.givenHtml)}${part(l.when, r.whenHtml)}${part(l.then, r.thenHtml)}${meta.length > 0 ? `<div class="sv-export-ac-meta">${meta.join(' · ')}</div>` : ''}</div>`;
    })
    .join('');
  return `<section class="sv-export-ac"><h2>${escapeText(section.heading)}</h2>${rows}</section>\n`;
}

const CR_BANNER_CSS = `<style>
.sv-export-cr-banner{margin:0 0 12px;padding:8px 12px;border:1px solid #92400e;border-radius:8px;background:rgba(245,158,11,.14);color:#fbbf24;font:14px/1.4 -apple-system,"Segoe UI",Roboto,sans-serif}
@media print{.sv-export-cr-banner{background:#fdf1dd;border-color:#d97706;color:#8a5a11}}
</style>
`;

// Only a project-bundle page can be the target of a ref (exportRefHref links `./x.html?item=`),
// so only it reads the query -- the single-screen file stays byte-identical (nav-renderer test).
const MOUNT_WITH_ITEM = ", {initialNodeId:new URLSearchParams(location.search).get('item')||undefined}";

/** JSON for an inline `<script>`: no `<` and no line separators left in it, the value unchanged. */
export function embedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

export function renderExportHtml(bundle: SpecBundle, viewerScript: string, nav?: ExportNav, extras?: ExportExtras): string {
  const banner = extras?.changeRequestBanner;
  const ac = extras?.acceptanceCriteria && extras.acceptanceCriteria.rows.length > 0 ? extras.acceptanceCriteria : undefined;
  const title = `${bundle.screen.name} — Spec`.replace(/</g, '&lt;');
  // Free text (a spec field, raw source text) could hold "</script>", or "<!--" then "<script",
  // which puts the HTML parser into a state where the real "</script>" no longer ends the inline
  // script. Every "<" becomes \u003c, so no markup survives in the JSON; U+2028/U+2029 too, for
  // older JS engines. This file is meant to be shared outside the app's trust boundary (phase-06
  // Risk Assessment), so treat embedded content as untrusted.
  const bundleJson = embedJson(bundle);
  return `<!doctype html>
<html lang="${escapeAttr(bundle.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${PAGE_CSS}${nav ? NAV_CSS : ''}${banner ? CR_BANNER_CSS : ''}${ac ? AC_CSS : ''}</head>
<body>
${nav ? renderNav(nav) : ''}${banner ? `<div class="sv-export-cr-banner" role="note">${escapeText(banner)}</div>\n` : ''}<div id="root"></div>
${ac ? renderAcSection(ac) : ''}<script>${viewerScript}</script>
<script>window.__BUNDLE__=${bundleJson};SpecViewer.mountSpecViewer(document.getElementById('root'), window.__BUNDLE__${nav ? MOUNT_WITH_ITEM : ''});</script>
</body>
</html>
`;
}
