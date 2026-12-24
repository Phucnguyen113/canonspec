import type { SpecBundle } from '@canonspec/shared';

// Table-of-contents page for a project-wide export bundle: the project overview and its business
// flows (linking to ./flows/<slug>.html) when the project has them, then one row per exported
// screen linking to ./screens/<slug>.html, plus the screens that could not be exported and why.
//
// Pure, like render-html.ts next to it -- no Prisma, no fs, no `new Date()`. The caller formats
// the export date and supplies every label, because this module cannot reach next-intl.

// Exported for render-flow-html.ts, the other static page of the bundle.
export function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

export interface IndexScreenRow {
  slug: string;
  screenId: string;
  name: string;
  status: string;
  /** Spec items that actually reach the viewer -- must use buildBundle's own filter. */
  itemCount: number;
  /** Code ("CR-3") of the open change request holding this screen; raw, escaped here. */
  changeRequest?: string;
}

export interface IndexSkippedRow {
  screenId: string;
  name: string;
  reason: 'build-failed';
}

export interface IndexLabels {
  heading: string;
  exportedAt: string;
  screenCount: string;
  colScreenId: string;
  colName: string;
  colStatus: string;
  colItems: string;
  skippedHeading: string;
  skippedBuildFailed: string;
  emptyState: string;
  offlineNote: string;
  overview: string;
  actors: string;
  flows: string;
  flowColCode: string;
  flowColName: string;
  flowColPurpose: string;
  flowColActors: string;
  flowColStatus: string;
}

export interface IndexOverview {
  /** Already rendered (specMarkdownToHtml), so already escaped. */
  bodyHtml: string;
  /** `name` is raw text, escaped here; `descriptionHtml` is rendered Markdown like bodyHtml. */
  actors: { name: string; descriptionHtml: string }[];
}

export interface IndexFlowRow {
  slug: string;
  code: string;
  name: string;
  /** Plain text, escaped here. */
  purpose: string;
  actors: string[];
  status: string;
}

export interface IndexModel {
  projectName: string;
  /** Already formatted by the caller, so this function stays deterministic. */
  exportedAt: string;
  lang: SpecBundle['lang'];
  screens: IndexScreenRow[];
  skipped: IndexSkippedRow[];
  /** null when the project has no overview: no section at all, not an empty one. */
  overview: IndexOverview | null;
  flows: IndexFlowRow[];
  labels: IndexLabels;
}

// Written by value rather than pulled from the app's Tailwind build: this page ships inside a
// zip that has to render with zero host CSS, and depending on a build artifact would couple the
// bundle's appearance to whenever the app was last compiled. Same reasoning as the viewer's own
// duplicated palette (packages/viewer/src/styles.ts).
// Dark-only, like the app and the per-screen pages this index links to. It used to follow
// `prefers-color-scheme`, which meant a reader on a light machine got a white index leading to
// dark screen pages -- the bundle looked like two different products stitched together.
export const INDEX_CSS = `<style>
:root{color-scheme:dark}
body{margin:0;padding:32px 20px;background:#09090b;color:#f4f4f5;font:15px/1.55 -apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:920px;margin:0 auto}
h1{margin:0 0 4px;font-size:22px}
h2{margin:32px 0 8px;font-size:16px}
h3{margin:16px 0 6px;font-size:14px}
.meta{margin:0 0 24px;color:#a1a1aa;font-size:13px}
.meta span+span::before{content:"·";margin:0 8px;color:#71717a}
table{width:100%;border-collapse:collapse}
th,td{padding:9px 10px;text-align:left;border-bottom:1px solid #27272a;vertical-align:top}
th{font-size:12px;font-weight:600;color:#a1a1aa;text-transform:uppercase;letter-spacing:.03em}
td.id,td.num{font-variant-numeric:tabular-nums;white-space:nowrap}
td.id{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;color:#71717a}
td.num{text-align:right}
td.purpose{white-space:pre-line}
a{color:#34d399;text-decoration:none}
a:hover{text-decoration:underline}
.tag{display:inline-block;padding:1px 7px;border-radius:999px;background:#18181b;color:#a1a1aa;font-size:12px}
.tag.approved{background:rgba(56,189,248,.14);color:#38bdf8}
.tag.review{background:rgba(245,158,11,.14);color:#fbbf24}
.tag.cr{margin-left:6px;background:rgba(245,158,11,.14);color:#fbbf24}
.note,.empty{color:#a1a1aa;font-size:13px}
.empty{padding:24px 0}
.skipped td{color:#71717a}
.prose p,.prose ul,.prose ol{margin:0 0 8px}
.prose ul,.prose ol{padding-left:22px}
.prose blockquote{margin:0 0 8px;padding-left:12px;border-left:3px solid #3f3f46}
.prose code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;background:#18181b;padding:0 4px;border-radius:4px}
.md-table,.md-code{overflow-x:auto;margin:0 0 8px}
.md-code{padding:8px 10px;border:1px solid #3f3f46;border-radius:6px;background:#18181b}
.md-code code{padding:0;background:none}
.md-table table{width:auto;min-width:50%;font-size:13px}
.md-table th,.md-table td{padding:4px 8px;border:1px solid #3f3f46;color:inherit;font-size:inherit;text-transform:none;letter-spacing:normal}
.md-table th{background:#18181b}
.ref{color:#34d399}
span.ref{color:#a1a1aa}
.actors{margin:0;padding-left:20px}
.actors li{margin:0 0 6px}
@media print{body{padding:0;background:#fff;color:#18181b}.meta,th,td.id,.note,.empty,.skipped td{color:#52525b}th,td{border-color:#e4e4e7}.md-table th,.md-table td{border-color:#d4d4d8}.md-table th,.md-code{background:#f4f4f5}.md-code{border-color:#d4d4d8}.prose blockquote{border-color:#d4d4d8}a{color:#18181b}.tag{background:#f4f4f5;color:#52525b}.tag.approved{background:#f0f9ff;color:#0369a1}.tag.review{background:#fdf1dd;color:#8a5a11}.tag.cr{background:#fdf1dd;color:#8a5a11}}
</style>
`;

const SKIP_REASON_LABEL: Record<IndexSkippedRow['reason'], keyof IndexLabels> = {
  'build-failed': 'skippedBuildFailed',
};

/** The draft/review/approved tag, shared by screens, flows and the flow page so one status
 * reads the same everywhere in the bundle. Status values are a fixed vocabulary but arrive as a
 * plain string; an unknown one just renders without a modifier class rather than breaking. */
export function renderStatusTag(status: string): string {
  const statusClass = status === 'approved' || status === 'review' ? ` ${status}` : '';
  return `<span class="tag${statusClass}">${escapeText(status)}</span>`;
}

function renderScreenRow(row: IndexScreenRow): string {
  const href = `./screens/${escapeAttr(row.slug)}.html`;
  return (
    '<tr>' +
    `<td class="id">${escapeText(row.screenId)}</td>` +
    `<td><a href="${href}">${escapeText(row.name)}</a></td>` +
    `<td>${renderStatusTag(row.status)}${row.changeRequest ? `<span class="tag cr">${escapeText(row.changeRequest)}</span>` : ''}</td>` +
    `<td class="num">${row.itemCount}</td>` +
    '</tr>'
  );
}

function renderScreenTable(model: IndexModel): string {
  const { labels } = model;
  if (model.screens.length === 0) {
    return `<p class="empty">${escapeText(labels.emptyState)}</p>`;
  }
  return (
    '<table><thead><tr>' +
    `<th>${escapeText(labels.colScreenId)}</th>` +
    `<th>${escapeText(labels.colName)}</th>` +
    `<th>${escapeText(labels.colStatus)}</th>` +
    `<th>${escapeText(labels.colItems)}</th>` +
    '</tr></thead><tbody>' +
    model.screens.map(renderScreenRow).join('') +
    '</tbody></table>'
  );
}

// Only rendered when something was actually skipped -- an empty "not exported" heading reads as
// a defect to whoever opens the bundle.
function renderSkipped(model: IndexModel): string {
  if (model.skipped.length === 0) return '';
  const rows = model.skipped
    .map(
      (row) =>
        '<tr>' +
        `<td class="id">${escapeText(row.screenId)}</td>` +
        `<td>${escapeText(row.name)}</td>` +
        `<td colspan="2">${escapeText(model.labels[SKIP_REASON_LABEL[row.reason]])}</td>` +
        '</tr>',
    )
    .join('');
  return `<h2>${escapeText(model.labels.skippedHeading)}</h2><table class="skipped"><tbody>${rows}</tbody></table>`;
}

function renderOverview(model: IndexModel): string {
  const { overview, labels } = model;
  if (!overview) return '';
  const actors =
    overview.actors.length === 0
      ? ''
      : `<h3>${escapeText(labels.actors)}</h3><ul class="actors">` +
        overview.actors.map((a) => `<li><strong>${escapeText(a.name)}</strong>${a.descriptionHtml ? `<div class="prose">${a.descriptionHtml}</div>` : ''}</li>`).join('') +
        '</ul>';
  return `<section><h2>${escapeText(labels.overview)}</h2><div class="prose">${overview.bodyHtml}</div>${actors}</section>\n`;
}

function renderFlowTable(model: IndexModel): string {
  const { flows, labels } = model;
  if (flows.length === 0) return '';
  const rows = flows
    .map(
      (flow) =>
        '<tr>' +
        `<td class="id"><a href="./flows/${escapeAttr(flow.slug)}.html">${escapeText(flow.code)}</a></td>` +
        `<td><a href="./flows/${escapeAttr(flow.slug)}.html">${escapeText(flow.name)}</a></td>` +
        `<td class="purpose">${escapeText(flow.purpose)}</td>` +
        `<td>${escapeText(flow.actors.join(', '))}</td>` +
        `<td>${renderStatusTag(flow.status)}</td>` +
        '</tr>',
    )
    .join('');
  return (
    `<h2>${escapeText(labels.flows)}</h2>` +
    '<table class="flows"><thead><tr>' +
    `<th>${escapeText(labels.flowColCode)}</th>` +
    `<th>${escapeText(labels.flowColName)}</th>` +
    `<th>${escapeText(labels.flowColPurpose)}</th>` +
    `<th>${escapeText(labels.flowColActors)}</th>` +
    `<th>${escapeText(labels.flowColStatus)}</th>` +
    `</tr></thead><tbody>${rows}</tbody></table>\n`
  );
}

// Overview and flows come before the screens: a reader new to the project needs the "what is
// this and who uses it" before a list of thirty screen ids. A project with neither renders
// exactly the screen list it always did -- both helpers return '' and the screens heading below
// is only added when there is a prologue to separate it from.
function renderPrologue(model: IndexModel): string {
  const prologue = renderOverview(model) + renderFlowTable(model);
  return prologue ? `${prologue}<h2>${escapeText(model.labels.heading)}</h2>\n` : '';
}

export function renderIndexHtml(model: IndexModel): string {
  const { labels } = model;
  const title = `${escapeText(model.projectName)} — ${escapeText(labels.heading)}`;
  return `<!doctype html>
<html lang="${escapeAttr(model.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${INDEX_CSS}</head>
<body>
<div class="wrap">
<h1>${escapeText(model.projectName)}</h1>
<p class="meta"><span>${escapeText(labels.heading)}</span><span>${escapeText(labels.exportedAt)}: ${escapeText(model.exportedAt)}</span><span>${escapeText(labels.screenCount)}: ${model.screens.length}</span></p>
${renderPrologue(model)}${renderScreenTable(model)}
${renderSkipped(model)}
<p class="note">${escapeText(labels.offlineNote)}</p>
</div>
</body>
</html>
`;
}
