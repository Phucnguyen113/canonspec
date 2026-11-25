// The text part of the checklist tools: a short report a person (or an agent) reads -- counts, and
// lists capped at 20 with "+n more". The structured content carries the full data.
import type { ImportReport, InspectReport } from './analyze';

const CAP = 20;

export function capped(items: string[], cap = CAP): string {
  return items.length > cap ? `${items.slice(0, cap).join(', ')}, +${items.length - cap} more` : items.join(', ');
}

const words = (m: Record<string, number>) =>
  capped(Object.entries(m).sort((a, b) => b[1] - a[1]).map(([w, n]) => `${JSON.stringify(w)} ×${n}`));

const SAMPLE_CHARS = 40;
const sample = (v: string) => JSON.stringify(v.length > SAMPLE_CHARS ? `${v.slice(0, SAMPLE_CHARS - 1)}…` : v).replace(/\\n/g, ' / ');

export function inspectText(report: InspectReport): string {
  const lines: string[] = [];
  // Sheets with the same header as an earlier one (one sheet per screen, same template) point at it,
  // so a 12-sheet workbook does not repeat its columns and samples 12 times.
  const layouts = new Map<string, string>();
  for (const s of report.sheets) {
    const head = `${s.name}${s.hidden ? ' (hidden)' : ''}`;
    if (s.headerRow === null) {
      lines.push(`${head}: no header row found in the first 20 rows`);
      continue;
    }
    lines.push(`${head}: header row ${s.headerRow}, ${s.dataRows} data rows, ${s.groupRows} group rows, ${s.acRefs} AC refs`);
    const cols = s.columns.filter((c) => c.header);
    const signature = cols.map((c) => `${c.col}=${c.header}`).join('|');
    const same = layouts.get(signature);
    if (same !== undefined) lines.push(`  columns: same as "${same}"`);
    else {
      layouts.set(signature, s.name);
      lines.push('  columns (with sample values):');
      for (const c of cols.slice(0, 40)) {
        const samples = c.samples.slice(0, 2).map(sample).join(', ');
        lines.push(`    ${c.col} ${c.header.replace(/\s*\n\s*/g, ' / ')}${samples ? `: ${samples}` : ''}`);
      }
    }
    if (Object.keys(s.resultWords).length) lines.push(`  result words: ${words(s.resultWords)}`);
  }
  if (report.profile) {
    lines.push(`Profile "${report.profile.name}":`);
    if (!report.profile.sheets.length) lines.push('  reads no sheet of this file (check sheets.include / exclude / skipHidden)');
    for (const s of report.profile.sheets) {
      lines.push(`  ${s.name}: screen ${s.screenCode ?? '(none found)'}, ${s.rows} rows, ${s.groupRows} group rows, ${s.refs} AC refs`);
      if (s.missingColumns.length) lines.push(`    not found: ${capped(s.missingColumns)}`);
      if (Object.keys(s.unknownResults).length) lines.push(`    unknown result words: ${words(s.unknownResults)}`);
    }
  }
  return lines.join('\n');
}

export function importText(report: ImportReport, recorded: { updated: string[]; unchanged: number; older: string[] } | null): string {
  const lines: string[] = [];
  for (const s of report.screens) {
    const r = s.results;
    const by = (k: string) => s.ac.filter((a) => a.result === k).length;
    const pending = s.ac.filter((a) => a.result === null).length;
    lines.push(`${s.screenCode} (${capped(s.sheets, 5)}): ${s.rows} rows · pass ${r.pass}, fail ${r.fail}, pending ${r.pending}, n/a ${r.na}, blank ${r.blank}`);
    lines.push(`  AC: ${by('ok')} ok, ${by('ng')} ng, ${by('hold')} hold, ${by('na')} n/a, ${pending} in progress${s.specVersion !== null ? ` · spec v${s.specVersion}` : ''}`);
    const ng = s.ac.filter((a) => a.result === 'ng');
    if (ng.length) lines.push(`  failing: ${capped(ng.map((a) => `${a.code} (${capped(a.failing, 3)})`))}`);
    if (s.acWithoutRows.length) lines.push(`  AC with no row: ${capped(s.acWithoutRows)}`);
    if (s.rowsWithoutAc.length) lines.push(`  rows with no AC: ${s.rowsWithoutAc.length}`);
    if (s.olderSpecRows.length) lines.push(`  rows written against an older spec version: ${capped(s.olderSpecRows)}`);
    if (s.unknownAcRefs.length) lines.push(`  refs to AC this screen does not have: ${capped(s.unknownAcRefs)}`);
  }
  if (!report.screens.length) lines.push('No rows matched a screen of this project.');
  if (report.unmatchedSheets.length) lines.push(`Sheets with no screen of this project: ${capped(report.unmatchedSheets)}`);
  if (report.sheetsWithoutHeader.length) lines.push(`Sheets without the profile's header row: ${capped(report.sheetsWithoutHeader)}`);
  if (report.rowsWithoutScreen) lines.push(`Rows with no screen: ${report.rowsWithoutScreen}`);
  if (Object.keys(report.unknownResults).length) lines.push(`Unknown result words (counted as blank): ${words(report.unknownResults)}`);
  if (recorded) {
    lines.push(`Recorded: ${recorded.updated.length} updated, ${recorded.unchanged} unchanged${recorded.older.length ? `, ${recorded.older.length} kept (a newer result is already recorded): ${capped(recorded.older)}` : ''}`);
  } else lines.push('Dry run: nothing recorded.');
  return lines.join('\n');
}

export function exportText(r: { fileName: string; sheets: string[]; rows: number; warnings: string[] }): string {
  const lines = [`${r.fileName}: ${r.rows} rows on ${r.sheets.length} sheets (${capped(r.sheets)})`];
  for (const w of r.warnings.slice(0, CAP)) lines.push(`warning: ${w}`);
  if (r.warnings.length > CAP) lines.push(`+${r.warnings.length - CAP} more warnings`);
  return lines.join('\n');
}

export function updateText(r: { updated: number; notFound: string[]; warnings: string[] }): string {
  const lines = [`Updated ${r.updated} rows.`];
  if (r.notFound.length) lines.push(`Not found: ${capped(r.notFound)}`);
  for (const w of r.warnings.slice(0, CAP)) lines.push(`warning: ${w}`);
  if (r.warnings.length > CAP) lines.push(`+${r.warnings.length - CAP} more warnings`);
  return lines.join('\n');
}
