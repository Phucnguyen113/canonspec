// Text report of a spec import (design 2026-12-14-spec-folder-import §7.5, 2026-12-22-spec-rewrite §5.10). Pure
// formatting: the caller (runImport) supplies the numbers.

/**
 * @typedef {{ created?: number, updated?: number, deleted?: number, unchanged?: number }} KindCounts
 * @typedef {{ kind: string, key: string }} RowRef
 * @typedef {{ added: string[], changed: string[], removed: string[], restored: string[], unchanged: number }} SourceChange
 * @typedef {{ kind: string, key: string, pieces: Array<{ key: string, removed: boolean }> }} StaleRef
 * @typedef {{
 *   source?: SourceChange, newlyRewritten?: RowRef[], stale?: StaleRef[], uncovered?: string[], notRewritten?: string[], staleDropped?: string[],
 * }} SourceReport
 *   What the sync did to the pieces (keys), the rows this import found edited in Canonspec (now rewritten, never
 *   overwritten), rewritten rows whose pieces changed or went (stale), pieces no row shows and, once rewritten
 *   there, pieces shown only verbatim (uncovered; `notRewritten` names the latter), and dropped pieces whose text
 *   changed or that left the file (staleDropped).
 * @typedef {SourceReport & {
 *   counts?: { designs?: KindCounts, sections?: KindCounts, items?: KindCounts, rules?: KindCounts, acs?: KindCounts, questions?: KindCounts },
 *   rulesByPrefix?: Record<string, number>,
 *   deleted?: RowRef[], sectionsRenamed?: Array<{ code: string, from: string, to: string }>,
 *   designsNotInFile?: string[], handMade?: number, unresolved?: string[], designsReplaced?: string[], historyUrl?: string,
 *   previousCommit?: string | null, commit?: string | null,
 * }} ImportResult  `import_screen_bundle` answer for one screen. `rulesByPrefix` counts the bundle's rules now in the
 *   screen by key prefix (BR, UI, MESSAGES, STATES). `deleted` holds rows gone from the file and rows still in it
 *   every piece of which other rows edited in Canonspec now hold (`ScreenReport.deletedCovered` tells them apart).
 * @typedef {SourceReport & {
 *   sharedSpecs?: KindCounts, actors?: KindCounts, overview?: string,
 *   skipped?: string[], covered?: RowRef[], keptNotInFile?: RowRef[], sharedLinkedItems?: number, unresolved?: string[],
 * }} ProjectResult  `import_project_bundle` answer. `covered`: rows kept as they are though other rows rewrote every
 *   piece of them.
 * @typedef {{ path: string, lines: [number, number] }} Unclaimed  file lines no source piece holds
 * @typedef {{
 *   screenId: string, version?: string, specPath: string,
 *   counts?: import('./count.mjs').Counts, server?: ImportResult,
 *   mismatches: import('./count.mjs').Mismatch[], notes: Array<{ kind: string, detail: string }>,
 *   historyUrl?: string, status: 'written' | 'dry-run' | 'blocked' | 'failed', error?: string,
 *   pendingSharedRefs?: number, unclaimed?: Unclaimed[], deletedCovered?: string[],
 *   commit?: string | null, dirty?: boolean,
 * }} ScreenReport  `pendingSharedRefs`: dry run only, references to shared specs the same run would create (taken out
 *   of `server.unresolved`). `deletedCovered`: `<kind>:<key>` of the `server.deleted` rows that are still in the file.
 *   `commit` / `dirty`: the run's source, shown also for a screen the server did not answer for.
 * @typedef {{ ref: string | null, commit: string | null, dirty: boolean, repoUrl: string | null, folderPath: string | null }} RunSource
 * @typedef {{ syncId: string, commit: string | null, previousCommit: string | null, removedScreens: string[] }
 *   | { skipped: string } | { error: string }} FinishReport  what closing the source sync said
 * @typedef {{
 *   screens: ScreenReport[], source?: RunSource, finish?: FinishReport,
 *   project?: { notes?: Array<{ kind: string, detail: string }>, error?: string, server?: ProjectResult, unclaimed?: Unclaimed[] },
 * }} RunReport
 * @typedef {{ color?: boolean }} FormatOptions  `color`: unclaimed text in yellow (for a terminal)
 */

const LABELS = { items: 'items', anchors: 'anchors', rules: 'rules', tables: 'tables', acs: 'AC', questions: 'questions', source: 'source' };
const label = (k) => LABELS[k].padEnd(10);
const total = (c) => (c ? (c.created ?? 0) + (c.updated ?? 0) + (c.unchanged ?? 0) : 0);

function breakdown(c) {
  const parts = [];
  if (c.created) parts.push(`created ${c.created}`);
  if (c.updated) parts.push(`updated ${c.updated}`);
  if (c.deleted) parts.push(`deleted ${c.deleted}`);
  if (c.unchanged) parts.push(`unchanged ${c.unchanged}`);
  return parts.length ? `   (${parts.join(', ')})` : '';
}

function line(kind, inFile, kindCounts, extra = '', verb = 'written') {
  const written = kindCounts ? `   ${verb} ${total(kindCounts)}${extra || breakdown(kindCounts)}` : extra ? `   ${extra.trim()}` : '';
  return `  ${label(kind)} in file ${inFile}${written}`;
}

// Item, rule and AC keys say what they are (`B4`, `BR-2`, `AC-6`); other kinds are named.
const rowName = (r) => (typeof r === 'string' ? r : r.kind === 'item' || r.kind === 'rule' || r.kind === 'ac' ? r.key : `${r.key} (${r.kind})`);
const quote = (xs) => xs.map((x) => `"${x}"`).join(', ');
const LIMIT = 10;
/** The first ten, then how many more. */
const capped = (xs, sep = ', ') => (xs.length > LIMIT ? `${xs.slice(0, LIMIT).join(sep)}${sep}… and ${xs.length - LIMIT} more` : xs.join(sep));
const short = (sha) => sha.slice(0, 7);
const yellow = (text, color) => (color ? `\x1b[33m${text}\x1b[39m` : text);

/** `  abc1234..def5678`, or `  at def5678` on a first sync (or the same commit again), `(dirty)` after; '' outside git. */
function range(r) {
  const commit = r.server?.commit ?? r.commit ?? null;
  if (!commit) return '';
  const previous = r.server?.previousCommit ?? null;
  const text = previous && previous !== commit ? `${short(previous)}..${short(commit)}` : `at ${short(commit)}`;
  return `  ${text}${r.dirty ? ' (dirty)' : ''}`;
}

/** The pieces the sync saw, rows now kept as rewritten, stale rows, uncovered pieces, changed dropped pieces and unclaimed text. */
function sourceLines(result, unclaimed, color) {
  const out = [];
  const s = result?.source;
  if (s) {
    const parts = [`pieces ${s.added.length + s.changed.length + s.restored.length + s.unchanged}`];
    for (const [name, keys] of [['added', s.added], ['changed', s.changed], ['removed', s.removed], ['restored', s.restored]]) {
      if (keys.length) parts.push(`${name} ${keys.length} (${capped(keys)})`);
    }
    out.push(`  ${label('source')} ${parts.join('   ')}`);
  }
  if (result?.newlyRewritten?.length) out.push(`  edited in Canonspec since the last import, now kept as rewritten: ${capped(result.newlyRewritten.map(rowName))}`);
  const stale = result?.stale ?? [];
  const changed = stale.map((x) => [x, x.pieces.filter((p) => !p.removed).map((p) => p.key)]).filter(([, keys]) => keys.length);
  if (changed.length) out.push(`  stale (source changed): ${capped(changed.map(([x, keys]) => `${rowName(x)} ← ${keys.join(', ')}`), ';  ')}`);
  const removed = stale.filter((x) => x.pieces.some((p) => p.removed));
  if (removed.length) {
    // The row alone when its whole source is gone; otherwise which of its pieces went.
    const named = removed.map((x) => (x.pieces.every((p) => p.removed) ? rowName(x) : `${rowName(x)} ← ${x.pieces.filter((p) => p.removed).map((p) => p.key).join(', ')}`));
    out.push(`  stale (source removed): ${capped(named, ';  ')}`);
  }
  const notRewritten = new Set(result?.notRewritten ?? []);
  const notShown = (result?.uncovered ?? []).filter((k) => !notRewritten.has(k));
  if (notShown.length) out.push(`  not shown anywhere: ${capped(notShown)}`);
  if (notRewritten.size) out.push(`  not rewritten yet: ${capped([...notRewritten])}`);
  if (result?.staleDropped?.length) out.push(`  dropped but changed in the file: ${capped(result.staleDropped)}`);
  if (unclaimed?.length) out.push(yellow(`  unclaimed text: ${capped(unclaimed.map((u) => `${u.path} lines ${u.lines[0]}–${u.lines[1]}`), '; ')}`, color));
  return out;
}

/** `! <kind>: …` for one mismatch. */
function mismatchLine(m) {
  const bits = [];
  if (m.kind === 'pieces') {
    const unsourced = m.unsourced ?? (m.named ? [] : m.missingInBundle);
    if (unsourced.length) bits.push(`no source piece for ${unsourced.join(', ')}`);
    for (const n of m.named ?? []) bits.push(`${n.element} names piece ${n.piece}, which the file does not have`);
  } else {
    if (m.missingInBundle.length) bits.push(`in file, not read: ${m.missingInBundle.join(', ')}`);
    if (m.extraInBundle.length) bits.push(`read, not in file: ${m.extraInBundle.join(', ')}`);
  }
  return `! ${m.kind}: ${bits.join('; ')}`;
}

/** @param {ScreenReport} r @param {FormatOptions} [options] */
export function formatScreenReport(r, { color = false } = {}) {
  const out = [];
  out.push(`${r.screenId}${r.version ? `  v${r.version}` : ''}  (${r.specPath})${range(r)}`);
  if (!r.counts) {
    out.push(`  failed: ${r.error ?? 'unknown error'}`);
    return out.join('\n');
  }
  const c = r.counts;
  const s = r.server?.counts;
  const verb = r.status === 'dry-run' ? 'would write' : 'written';
  out.push(line('items', c.items.length, s?.items, '', verb));
  out.push(`  ${label('anchors')} in file ${c.anchors.length}${s ? `   ${verb} ${c.anchors.length - (r.mismatches.find((m) => m.kind === 'anchors')?.missingInBundle.length ?? 0)}` : ''}`);
  // BR + UI are the rules with an anchor in the file; MESSAGES / STATES are tables, shown apart.
  const byPrefix = r.server?.rulesByPrefix;
  const ruleTotal = c.br.length + c.ui.length;
  const ruleCounts = byPrefix ? { created: (byPrefix.BR ?? 0) + (byPrefix.UI ?? 0) } : undefined;
  out.push(line('rules', ruleTotal, ruleCounts, `   (BR ${c.br.length}, UI ${c.ui.length})`, verb));
  const tables = Object.entries(byPrefix ?? {}).filter(([p]) => p !== 'BR' && p !== 'UI');
  if (tables.length) out.push(`  ${label('tables')} ${tables.map(([p, n]) => `${p} ${n}`).join(', ')}`);
  out.push(line('acs', c.acs.length, s?.acs, '', verb));
  out.push(line('questions', c.questions.length, s?.questions, '', verb));
  for (const m of r.mismatches) out.push(mismatchLine(m));
  const unresolved = r.server?.unresolved ?? [];
  out.push(`  unresolved references: ${unresolved.length ? unresolved.join('; ') : 'none'}`);
  if (r.pendingSharedRefs) out.push(`  shared-spec references: ${r.pendingSharedRefs} resolve once the shared specs are written`);
  const skipped = r.notes.filter((n) => n.kind === 'skipped-heading').map((n) => n.detail);
  if (skipped.length) out.push(`  skipped headings: ${quote(skipped)}`);
  const other = r.notes.filter((n) => n.kind !== 'skipped-heading');
  const byKind = new Map();
  for (const n of other) byKind.set(n.kind, [...(byKind.get(n.kind) ?? []), n.detail]);
  for (const [kind, details] of byKind) out.push(`  ${kind} (${details.length}): ${details.join('; ')}`);
  if (r.server?.designsNotInFile?.length) out.push(`  design images not in the file, kept: ${r.server.designsNotInFile.join(', ')}`);
  if (r.server?.handMade) out.push(`  added by hand in Canonspec, untouched: ${r.server.handMade}`);
  if (r.server?.designsReplaced?.length) out.push(`  design images replaced: ${r.server.designsReplaced.join(', ')}`);
  if (r.server?.sectionsRenamed?.length) out.push(`  sections renamed: ${r.server.sectionsRenamed.map((x) => `${x.code} "${x.from}" → "${x.to}"`).join(', ')}`);
  // The server deletes a row that left the file, and also one still in it whose every piece other rows, edited in
  // Canonspec, now hold.
  const covered = new Set(r.deletedCovered ?? []);
  const deleted = r.server?.deleted ?? [];
  const gone = deleted.filter((d) => !covered.has(`${d.kind}:${d.key}`));
  const held = deleted.filter((d) => covered.has(`${d.kind}:${d.key}`));
  if (gone.length) out.push(`  deleted (not in the file any more): ${gone.map(rowName).join(', ')}`);
  if (held.length) out.push(`  deleted (rows edited in Canonspec now hold all of its source): ${held.map(rowName).join(', ')}`);
  out.push(...sourceLines(r.server, r.unclaimed, color));
  // The screen board: the screen with its items pinned, and its version history.
  if (r.historyUrl) out.push(`  → open: ${r.historyUrl}`);
  if (r.status === 'blocked') out.push('  not written: the counts above disagree (re-run with --force to write anyway)');
  else if (r.status === 'dry-run') out.push('  dry run: nothing written');
  else if (r.status === 'failed') out.push(`  failed: ${r.error ?? 'unknown error'}`);
  return out.join('\n');
}

function projectLines(project, color) {
  const p = project?.server;
  const out = [];
  if (p) {
    const kinds = [['shared specs', p.sharedSpecs], ['actors', p.actors]].filter(([, c]) => c);
    out.push(`project: ${[...kinds.map(([n, c]) => `${n} ${total(c)} ${breakdown(c).trim()}`.trim()), p.overview ? `overview ${p.overview}` : ''].filter(Boolean).join('; ')}`);
    if (p.unresolved?.length) out.push(`  unresolved references: ${p.unresolved.join('; ')}`);
    for (const s of p.skipped ?? []) out.push(`  skipped: ${s}`);
    if (p.covered?.length) out.push(`  kept, every piece rewritten elsewhere: ${p.covered.map(rowName).join(', ')}`);
    if (p.keptNotInFile?.length) out.push(`  not in the folder, left alone: ${p.keptNotInFile.map(rowName).join(', ')}`);
    if (p.sharedLinkedItems) out.push(`  items linked by hand to a rewritten shared spec: ${p.sharedLinkedItems}`);
  }
  const source = sourceLines(p, project?.unclaimed, color);
  if (source.length && !p) out.push('project:');
  out.push(...source);
  return out;
}

/** `Source: <ref> @ <commit> (<repo>)`; nothing outside git. */
function sourceHeader(source) {
  if (!source?.commit) return [];
  return [`Source: ${source.ref ?? 'working tree'} @ ${short(source.commit)}${source.dirty ? ' (dirty)' : ''}${source.repoUrl ? ` (${source.repoUrl})` : ''}`];
}

function finishLines(finish) {
  if (!finish) return [];
  if ('error' in finish) return [`source sync: failed: ${finish.error}`];
  if ('skipped' in finish) return [`source sync: not recorded (${finish.skipped})`];
  return finish.removedScreens?.length ? [`screens no longer in the folder: ${finish.removedScreens.join(', ')}`] : [];
}

/** @param {RunReport} r @param {FormatOptions} [options] */
export function formatRunReport(r, { color = false } = {}) {
  const parts = [...sourceHeader(r.source)];
  if (r.project?.error) parts.push(`project: failed: ${r.project.error}`);
  for (const n of r.project?.notes ?? []) parts.push(`project: ${n.kind}: ${n.detail}`);
  parts.push(...projectLines(r.project, color));
  if (parts.length) parts.push('');
  for (const s of r.screens) parts.push(formatScreenReport(s, { color }), '');
  const finish = finishLines(r.finish);
  if (finish.length) parts.push(...finish, '');
  const tally = new Map();
  for (const s of r.screens) tally.set(s.status, (tally.get(s.status) ?? 0) + 1);
  const order = ['written', 'dry-run', 'blocked', 'failed'];
  const summary = order.filter((k) => tally.has(k)).map((k) => `${tally.get(k)} ${k}`).join(', ');
  parts.push(`${r.screens.length} screen${r.screens.length === 1 ? '' : 's'}: ${summary || 'none'}`);
  return parts.join('\n');
}
