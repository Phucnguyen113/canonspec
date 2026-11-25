// Writes results into a checklist file (contract C3 `checklist_update`): for each update, the rows
// with that ID (optionally only on one sheet) get the run's result / tester / date / note cells
// set. Everything else in the file is left as it was. Pure.
import { z } from 'zod';
import { baseName, csvGrid, decodeCsv, fileKind, loadExcel, parseCsv, serializeCsv, worksheetGrid, type SheetGrid } from './grid';
import { findHeaderBand, mapColumns, readTable, type ColumnMap, type ParsedRow } from './layout';
import { ChecklistError, normWord, profileReadsSheet, type ResolvedProfile, type ResultKind } from './profile';

export const checklistUpdateSchema = z.object({
  id: z.string().trim().min(1).max(200),
  sheet: z.string().max(200).optional(),
  run: z.union([z.number().int().min(1).max(10), z.string().min(1).max(100)]).optional(),
  result: z.string().trim().min(1).max(100),
  tester: z.string().max(200).optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD').optional(),
  note: z.string().max(4000).optional(),
});
export type ChecklistUpdate = z.infer<typeof checklistUpdateSchema>;
export const UPDATES_MAX = 2000;

export interface UpdateResult {
  buffer: Buffer;
  /** Rows written (one update can match a row on several sheets). */
  updated: number;
  notFound: string[];
  warnings: string[];
}

const KIND_ALIASES: Record<string, ResultKind> = { pass: 'pass', ok: 'pass', fail: 'fail', ng: 'fail', pending: 'pending', hold: 'pending', na: 'na', 'n/a': 'na' };

/** The word to write: a word of the profile, as the profile spells it; else the profile's first word
 * for a kind (`pass`, `fail`, `pending`, `na`; also `ok`, `ng`, `hold`). */
export function resultWordFor(result: string, profile: ResolvedProfile): string | null {
  const own = profile.spelling.get(normWord(result));
  if (own) return own;
  const kind = KIND_ALIASES[normWord(result)];
  return kind ? profile.resultWord[kind] : null;
}

interface Target {
  sheet: SheetGrid;
  map: ColumnMap;
  rows: ParsedRow[];
}

function targets(grids: SheetGrid[], profile: ResolvedProfile): Target[] {
  return grids.flatMap((sheet) => {
    if (!profileReadsSheet(profile, sheet)) return [];
    const band = findHeaderBand(sheet, profile.headerMatch);
    if (!band) return [];
    const map = mapColumns(band, profile);
    return [{ sheet, map, rows: readTable(sheet, band, map, profile).rows }];
  });
}

/** A Notes line that carries spec references (an AC code or the spec version stamp). */
function refLine(line: string, profile: ResolvedProfile): boolean {
  return new RegExp(profile.acPattern, 'i').test(line) || new RegExp(profile.specVersionPattern, 'i').test(line);
}

type Write = { sheet: string; row: number; col: number; value: string | Date };

function plan(found: Target[], updates: ChecklistUpdate[], profile: ResolvedProfile): { writes: Write[]; updated: number; notFound: string[]; warnings: string[] } {
  const writes: Write[] = [];
  const notFound: string[] = [];
  const warnings: string[] = [];
  let updated = 0;
  for (const u of updates) {
    const word = resultWordFor(u.result, profile);
    if (!word) {
      warnings.push(`${u.id}: "${u.result}" is not a result word of the profile -- not written`);
      continue;
    }
    let hit = false;
    for (const t of found) {
      if (u.sheet !== undefined && t.sheet.name.toLowerCase() !== u.sheet.toLowerCase()) continue;
      const runIndex = u.run === undefined ? 0 : typeof u.run === 'number' ? u.run - 1 : t.map.runs.findIndex((r) => r.env !== null && normWord(r.env) === normWord(String(u.run)));
      const run = t.map.runs[runIndex];
      for (const row of t.rows) {
        if (row.id.trim() !== u.id) continue;
        hit = true;
        if (!run) {
          warnings.push(`${u.id} on ${t.sheet.name}: no run ${String(u.run)} -- not written`);
          continue;
        }
        writes.push({ sheet: t.sheet.name, row: row.row, col: run.result, value: word });
        if (u.tester !== undefined && run.tester !== null) writes.push({ sheet: t.sheet.name, row: row.row, col: run.tester, value: u.tester });
        if (u.date !== undefined && run.date !== null) {
          const [y, m, d] = u.date.split('-').map(Number) as [number, number, number];
          writes.push({ sheet: t.sheet.name, row: row.row, col: run.date, value: new Date(Date.UTC(y, m - 1, d)) });
        }
        if (u.note !== undefined) {
          if (run.note !== null) writes.push({ sheet: t.sheet.name, row: row.row, col: run.note, value: u.note });
          else if (t.map.columns.notes?.[0] !== undefined) {
            // The run has no note column of its own: the note goes into the shared Notes column, where
            // the spec references live (`Spec v3 · AC-1`). Those lines stay, or the row loses its AC.
            const keep = (row.fields.notes ?? '').split('\n').filter((line) => refLine(line, profile));
            writes.push({ sheet: t.sheet.name, row: row.row, col: t.map.columns.notes[0], value: [...keep, u.note].join('\n') });
          }
        }
        updated += 1;
      }
    }
    if (!hit) notFound.push(u.sheet ? `${u.id} (${u.sheet})` : u.id);
  }
  return { writes, updated, notFound, warnings };
}

export async function applyChecklistUpdates(buffer: Buffer, fileName: string, profile: ResolvedProfile, updates: ChecklistUpdate[]): Promise<UpdateResult> {
  if (updates.length > UPDATES_MAX) throw new ChecklistError(`At most ${UPDATES_MAX} updates per call.`);
  if (fileKind(fileName) === 'csv') {
    const table = parseCsv(decodeCsv(buffer));
    const p = plan(targets([csvGrid(baseName(fileName), table)], profile), updates, profile);
    for (const w of p.writes) {
      const row = (table[w.row - 1] ??= []);
      while (row.length < w.col) row.push('');
      row[w.col - 1] = w.value instanceof Date ? w.value.toISOString().slice(0, 10) : w.value;
    }
    return { buffer: Buffer.from(`﻿${serializeCsv(table)}`, 'utf8'), updated: p.updated, notFound: p.notFound, warnings: p.warnings };
  }
  const wb = await loadExcel(buffer);
  const p = plan(targets(wb.worksheets.map(worksheetGrid), profile), updates, profile);
  for (const w of p.writes) {
    const cell = wb.getWorksheet(w.sheet)!.getRow(w.row).getCell(w.col);
    cell.value = w.value;
    if (w.value instanceof Date && !cell.numFmt) cell.numFmt = 'yyyy-mm-dd';
  }
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), updated: p.updated, notFound: p.notFound, warnings: p.warnings };
}
