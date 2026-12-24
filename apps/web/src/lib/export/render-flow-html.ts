import { parseSpecMarkdown, type FlowStepKind, type SpecMdBlock, type SpecMdInline, type SpecMdList, type SpecMdTable, type SpecRefKind } from '@canonspec/shared';
import { escapeAttr, escapeText, INDEX_CSS, renderStatusTag } from './render-index-html';

// One business flow as a static page of the project export (flows/<slug>.html): the flow told as
// numbered steps, each screen step linking to ../screens/<slug>.html. Pure, like the index next
// to it -- no Prisma, no next-intl; build-project-zip.ts resolves languages, labels and hrefs.

// ---- spec Markdown -> HTML ------------------------------------------------------------------

/** Renders spec Markdown (the subset parseSpecMarkdown reads) as escaped static HTML. A ref
 * becomes a link when `hrefFor` names a file in the bundle and a plain label otherwise; its text
 * always comes from `labelFor`, which is where the caller keeps CS-xx codes out of a customer
 * file and swaps a stored label for the target's current one. */
export function specMarkdownToHtml(
  markdown: string,
  hrefFor: (kind: SpecRefKind, id: string) => string | undefined,
  labelFor: (kind: SpecRefKind, id: string, fallback: string) => string,
): string {
  const inline = (nodes: SpecMdInline[]): string =>
    nodes
      .map((node) => {
        switch (node.t) {
          case 'text':
            return escapeText(node.v);
          case 'strong':
            return `<strong>${inline(node.c)}</strong>`;
          case 'em':
            return `<em>${inline(node.c)}</em>`;
          case 'del':
            return `<del>${inline(node.c)}</del>`;
          case 'code':
            return `<code>${escapeText(node.v)}</code>`;
          case 'br':
            return '<br>';
          case 'link':
            // parseSpecMarkdown only lets http(s)/mailto through.
            return `<a href="${escapeAttr(node.href)}" rel="noopener noreferrer">${inline(node.c)}</a>`;
          case 'ref': {
            const label = escapeText(labelFor(node.kind, node.id, node.label));
            const href = hrefFor(node.kind, node.id);
            return href ? `<a class="ref" href="${escapeAttr(href)}">${label}</a>` : `<span class="ref">${label}</span>`;
          }
        }
      })
      .join('');
  const list = (l: SpecMdList): string => {
    const open = l.t === 'ol' && l.start !== 1 ? `<ol start="${l.start}">` : `<${l.t}>`;
    return `${open}${l.items.map((item) => `<li>${inline(item.c)}${item.sub ? list(item.sub) : ''}</li>`).join('')}</${l.t}>`;
  };
  const block = (b: SpecMdBlock): string => {
    if (b.t === 'p') return `<p>${inline(b.c)}</p>`;
    if (b.t === 'h') return `<p><strong>${inline(b.c)}</strong></p>`;
    if (b.t === 'table') return table(b);
    if (b.t === 'code') return `<pre class="md-code"><code>${escapeText(b.v)}</code></pre>`;
    if (b.t === 'quote') return `<blockquote>${b.c.map(block).join('')}</blockquote>`;
    return list(b);
  };
  // Rows are held to the header's width (as SpecText does): short ones padded, extra cells dropped.
  const table = (t: SpecMdTable): string => {
    const th = t.head.map((cell) => `<th>${inline(cell)}</th>`).join('');
    const rows = t.rows.map((row) => `<tr>${t.head.map((_, i) => `<td>${inline(row[i] ?? [])}</td>`).join('')}</tr>`).join('');
    return `<div class="md-table"><table><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table></div>`;
  };
  return parseSpecMarkdown(markdown, { tables: true }).map(block).join('');
}

/** The same Markdown as one line of plain text (the index's flow table): markup dropped, refs
 * read through `labelFor` exactly as in specMarkdownToHtml, blocks joined by a space. A table is
 * the exception, as in stripMarkdown: its own lines, one per row, cells joined by ` · `. Raw text
 * -- the caller escapes it. */
export function specMarkdownToText(markdown: string, labelFor: (kind: SpecRefKind, id: string, fallback: string) => string): string {
  const inline = (nodes: SpecMdInline[]): string =>
    nodes
      .map((node) => {
        if (node.t === 'text' || node.t === 'code') return node.v;
        if (node.t === 'br') return ' ';
        if (node.t === 'ref') return labelFor(node.kind, node.id, node.label);
        return inline(node.c);
      })
      .join('');
  const list = (l: SpecMdList): string[] => l.items.flatMap((item) => [inline(item.c), ...(item.sub ? list(item.sub) : [])]);
  const lines = (b: Exclude<SpecMdBlock, SpecMdTable>): string[] =>
    b.t === 'quote' ? b.c.flatMap((c) => (c.t === 'table' ? [] : lines(c))) : b.t === 'p' || b.t === 'h' ? [inline(b.c)] : b.t === 'code' ? [b.v] : list(b);
  const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();
  let out = '';
  let afterTable = false;
  for (const b of parseSpecMarkdown(markdown, { tables: true })) {
    const isTable = b.t === 'table';
    const text = isTable
      ? [b.head, ...b.rows].map((row) => row.map((cell) => oneLine(inline(cell))).filter(Boolean).join(' · ')).join('\n')
      : oneLine(lines(b).join(' '));
    if (!text) continue;
    if (out) out += isTable || afterTable ? '\n' : ' ';
    out += text;
    afterTable = isTable;
  }
  return out;
}

// ---- the flow page --------------------------------------------------------------------------

export interface FlowPageLabels {
  /** Carries an {n} placeholder, e.g. 'Step {n}'. */
  stepN: string;
  external: string;
  broken: string;
  backToIndex: string;
  purpose: string;
}

export interface ExportFlowStep {
  n: number;
  kind: FlowStepKind;
  /** Raw text, escaped here. */
  actor: string | null;
  /** Relative to flows/; null when the screen is not in the bundle (the label still shows). */
  screenHref: string | null;
  screenLabel: string | null;
  /** External step title, raw text. */
  title: string | null;
  /** Broken step: the last known "<screenId> <name>", raw text. */
  targetLabel: string | null;
  /** Already rendered by specMarkdownToHtml; '' when there is no note. */
  noteHtml: string;
}

export interface ExportFlowModel {
  code: string;
  name: string;
  /** Already rendered by specMarkdownToHtml; '' hides the purpose section. */
  purposeHtml: string;
  status: string;
  steps: ExportFlowStep[];
  lang: string;
  labels: FlowPageLabels;
}

const FLOW_CSS = `<style>
.back{display:inline-block;margin:0 0 16px;font-size:13px}
h1 .code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#a1a1aa;margin-right:8px}
.status{margin:0 0 20px}
.steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px}
.step{display:flex;gap:16px;padding:14px 16px;border:1px solid #27272a;border-radius:10px;background:#111114}
.step-head{flex:0 0 120px;display:flex;flex-direction:column;gap:6px;font-size:13px}
.step-n{font-weight:600}
.step-body{flex:1;min-width:0}
.target{margin:0 0 6px;font-weight:600}
.tag.broken{background:rgba(239,68,68,.14);color:#f87171}
.tag.actor{background:rgba(16,185,129,.12);color:#34d399}
@media (max-width:600px){.step{flex-direction:column;gap:8px}.step-head{flex:none;flex-direction:row;align-items:center}}
@media print{.step{background:#fff;border-color:#e4e4e7}.tag.broken{background:#fdecec;color:#a11d1d}.tag.actor{background:#ecfdf5;color:#047857}}
</style>
`;

function renderStep(step: ExportFlowStep, labels: FlowPageLabels): string {
  const head =
    `<span class="step-n">${escapeText(labels.stepN.replaceAll('{n}', String(step.n)))}</span>` +
    (step.actor ? `<span><span class="tag actor">${escapeText(step.actor)}</span></span>` : '');
  let target = '';
  if (step.kind === 'screen') {
    const label = escapeText(step.screenLabel ?? '');
    target = `<p class="target">${step.screenHref ? `<a href="${escapeAttr(step.screenHref)}">${label}</a>` : label}</p>`;
  } else if (step.kind === 'external') {
    target = `<p class="target"><span class="tag">${escapeText(labels.external)}</span> ${escapeText(step.title ?? '')}</p>`;
  } else {
    target = `<p class="target"><span class="tag broken">${escapeText(labels.broken)}</span>${step.targetLabel ? ` <span class="note">${escapeText(step.targetLabel)}</span>` : ''}</p>`;
  }
  const note = step.noteHtml ? `<div class="prose">${step.noteHtml}</div>` : '';
  return `<li class="step ${step.kind}"><div class="step-head">${head}</div><div class="step-body">${target}${note}</div></li>`;
}

export function renderFlowHtml(model: ExportFlowModel): string {
  const { labels } = model;
  const purpose = model.purposeHtml ? `<h2>${escapeText(labels.purpose)}</h2><div class="prose">${model.purposeHtml}</div>\n` : '';
  return `<!doctype html>
<html lang="${escapeAttr(model.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(model.code)} ${escapeText(model.name)}</title>
${INDEX_CSS}${FLOW_CSS}</head>
<body>
<div class="wrap">
<a class="back" href="../index.html">&larr; ${escapeText(labels.backToIndex)}</a>
<h1><span class="code">${escapeText(model.code)}</span>${escapeText(model.name)}</h1>
<p class="status">${renderStatusTag(model.status)}</p>
${purpose}<ol class="steps">${model.steps.map((s) => renderStep(s, labels)).join('')}</ol>
</div>
</body>
</html>
`;
}
