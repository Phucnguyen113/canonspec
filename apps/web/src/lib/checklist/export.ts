// Lays checklist rows (contract C2: one object per row with the profile's column keys, `ac` = AC
// numbers of that row's screen) into the team's template: the template sheet is copied once per
// screen (values, styles, merges, column widths, row heights, frozen panes, dropdowns), rows go
// below its header, styled and validated like the template's first data row, and summary formulas
// above the header that count the table are stretched to the last row written. Without a template,
// a plain sheet with the profile's header texts. Pure: the caller supplies screen versions.
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { BORDER, HEADER_FILL, SECTION_FILL, sheetNamer } from '@/lib/export/excel/sheet-style';
import { loadExcel, worksheetGrid } from './grid';
import { findHeaderBand, mapColumns, rowKind, type ColumnMap, type HeaderBand } from './layout';
import { ChecklistError, COLUMN_KEYS, profileReadsSheet, type ColumnKey, type ResolvedProfile } from './profile';

const cellText = z.string().max(8000);

export const exportRowSchema = z.object({
  group: z.string().max(500).optional(),
  screen: z.string().max(200).optional(),
  id: z.string().max(200).optional(),
  area: z.union([cellText, z.array(cellText).max(10)]).optional(),
  role: cellText.optional(),
  precondition: cellText.optional(),
  steps: cellText.optional(),
  expected: cellText.optional(),
  priority: cellText.optional(),
  notes: cellText.optional(),
  viewpoint: cellText.optional(),
  testData: cellText.optional(),
  ac: z.array(z.number().int().positive()).max(100).optional(),
});
export type ExportRow = z.infer<typeof exportRowSchema>;
export const EXPORT_ROWS_MAX = 5000;

export interface ExportOptions {
  profile: ResolvedProfile;
  rows: ExportRow[];
  /** Current version per screen code (null = the screen has none yet). */
  versions: Map<string, number | null>;
  /** Screen codes of the project: a row's screen outside it gets a warning. */
  knownScreens?: Set<string>;
  template?: Buffer;
  templateSheet?: string;
  /** Keep the template's other sheets: the new sheets are added to the template workbook. */
  into?: boolean;
}

export interface ExportResult {
  buffer: Buffer;
  sheets: string[];
  rows: number;
  warnings: string[];
}

/** `Spec v3 · AC-1, AC-2` -- what import reads back as the row's spec version and references. */
export function stampLine(version: number | null, ac: number[] | undefined): string {
  const parts: string[] = [];
  if (version !== null) parts.push(`Spec v${version}`);
  if (ac?.length) parts.push(ac.map((n) => `AC-${n}`).join(', '));
  return parts.join(' · ');
}

/** Rows grouped per screen, in order; a group row goes with the data row that follows it. */
function rowsPerScreen(rows: ExportRow[]): Map<string, ExportRow[]> {
  const out = new Map<string, ExportRow[]>();
  let current = '';
  let pending: ExportRow[] = [];
  for (const row of rows) {
    if (row.group !== undefined && !row.id && !row.steps && !row.expected) {
      pending.push(row);
      continue;
    }
    current = row.screen?.trim() || current;
    out.set(current, [...(out.get(current) ?? []), ...pending, row]);
    pending = [];
  }
  if (pending.length) out.set(current, [...(out.get(current) ?? []), ...pending]);
  return out;
}

const isGroup = (row: ExportRow) => row.group !== undefined && !row.id && !row.steps && !row.expected;

/** Where each key is written, and where the stamp goes (the first mapped ref column other than id). */
function stampColumn(profile: ResolvedProfile, map: ColumnMap): number | null {
  for (const key of profile.refColumns) {
    if (key === 'id') continue;
    const cols = map.columns[key];
    if (cols?.length) return cols[0]!;
  }
  return null;
}

function rowValues(row: ExportRow, map: ColumnMap, stampCol: number | null, stamp: string): Map<number, string> {
  const values = new Map<number, string>();
  for (const key of COLUMN_KEYS) {
    const cols = map.columns[key];
    const raw = key === 'screen' ? row.screen : (row as Record<ColumnKey, string | string[] | undefined>)[key];
    if (!cols?.length || raw === undefined) continue;
    const parts = (Array.isArray(raw) ? raw : [raw]).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) continue;
    if (cols.length === 1) values.set(cols[0]!, parts.join(' / '));
    else cols.forEach((c, i) => {
      const v = i === cols.length - 1 ? parts.slice(i).join(' / ') : parts[i];
      if (v) values.set(c, v);
    });
  }
  if (stampCol !== null && stamp) {
    const before = values.get(stampCol);
    values.set(stampCol, before ? `${before}\n${stamp}` : stamp);
  }
  return values;
}

// ---- template copy ----

// exceljs keeps a sheet's dropdowns per cell address in `dataValidations.model`; its typings
// leave the property out.
const dvModel = (ws: ExcelJS.Worksheet) => (ws as unknown as { dataValidations: { model: Record<string, ExcelJS.DataValidation> } }).dataValidations.model;

const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

const RANGE = /(\$?)([A-Z]{1,3})(\$?)(\d+):(\$?)([A-Z]{1,3})(\$?)(\d+)/g;

/** Summary formulas count the table: `COUNTIF(K10:K200,"Pass")` with the header on row 8 becomes
 * `COUNTIF(K9:K<last row>,"Pass")`. Only ranges that start below the header move; they start at the
 * first row under the header (the template may have had a group row there, the export may not). */
export function stretchFormula(formula: string, headerBottom: number, lastRow: number): string {
  return formula.replace(RANGE, (all, d1, c1, d2, r1, d3, c2, d4) => {
    const start = Number(r1);
    if (start <= headerBottom) return all;
    const first = headerBottom + 1;
    return `${d1}${c1}${d2}${first}:${d3}${c2}${d4}${Math.max(first, lastRow)}`;
  });
}

function stretchRef(ref: string, headerBottom: number, lastRow: number): string {
  return ref.split(/\s+/).map((part) => (part.includes(':') ? stretchFormula(part, headerBottom, lastRow) : part)).join(' ');
}

interface TemplateModel {
  ws: ExcelJS.Worksheet;
  band: HeaderBand;
  map: ColumnMap;
  /** The first data row and the first group row of the template, to style new rows like them. */
  dataRow: number;
  groupRow: number | null;
  groupSpan: number;
  merges: string[];
}

function cellValueForCopy(cell: ExcelJS.Cell): ExcelJS.CellValue {
  if (cell.type === ExcelJS.ValueType.Merge) return null;
  if (cell.type === ExcelJS.ValueType.Formula) return { formula: cell.formula } as ExcelJS.CellFormulaValue;
  return clone(cell.value);
}

/** List dropdowns that read another sheet or a defined name break in a workbook without that sheet. */
function referencesElsewhere(dv: ExcelJS.DataValidation): boolean {
  return (dv.formulae ?? []).some((f) => typeof f === 'string' && (f.includes('!') || /^[A-Za-z_][\w.]*$/.test(f.trim())));
}

function copyTemplate(t: TemplateModel, dst: ExcelJS.Worksheet, lastRow: number, keepOutsideRefs: boolean) {
  const src = t.ws;
  const head = t.band.bottom;
  dst.properties = { ...dst.properties, ...clone(src.properties) };
  dst.views = clone(src.views);
  dst.pageSetup = { ...dst.pageSetup, ...clone(src.pageSetup), printArea: undefined };
  src.columns?.forEach((col, i) => {
    const d = dst.getColumn(i + 1);
    if (col.width !== undefined) d.width = col.width;
    if (col.hidden) d.hidden = true;
    if (col.outlineLevel) d.outlineLevel = col.outlineLevel;
  });
  for (let r = 1; r <= head; r++) {
    const s = src.getRow(r);
    const d = dst.getRow(r);
    if (s.height) d.height = s.height;
    if (s.hidden) d.hidden = true;
    s.eachCell({ includeEmpty: true }, (cell, c) => {
      const out = d.getCell(c);
      let value = cellValueForCopy(cell);
      if (value && typeof value === 'object' && 'formula' in value && r < t.band.top) {
        value = { formula: stretchFormula((value as ExcelJS.CellFormulaValue).formula, head, lastRow) } as ExcelJS.CellFormulaValue;
      }
      if (value !== null && value !== undefined) out.value = value;
      out.style = clone(cell.style);
    });
  }
  for (const range of t.merges) {
    const m = /^[A-Z]+(\d+):[A-Z]+(\d+)$/.exec(range);
    if (m && Number(m[2]) <= head) dst.mergeCells(range);
  }
  const dvs = dvModel(src);
  const dstDvs = { model: dvModel(dst) };
  let dropped = false;
  const keep = (dv: ExcelJS.DataValidation) => {
    if (keepOutsideRefs || !referencesElsewhere(dv)) return true;
    dropped = true;
    return false;
  };
  for (const [address, dv] of Object.entries(dvs)) {
    const m = /^[A-Z]+(\d+)$/.exec(address);
    if (dv && m && Number(m[1]) <= head && keep(dv)) dstDvs.model[address] = clone(dv);
  }
  if (src.autoFilter && typeof src.autoFilter === 'string') dst.autoFilter = stretchRef(src.autoFilter, head, lastRow);
  const cfs = (src as unknown as { conditionalFormattings?: { ref: string; rules: unknown[] }[] }).conditionalFormattings ?? [];
  for (const cf of cfs) dst.addConditionalFormatting({ ref: stretchRef(cf.ref, head, lastRow), rules: clone(cf.rules) as ExcelJS.ConditionalFormattingRule[] });
  return { dvs, keep, dropped: () => dropped };
}

function styleRowLike(t: TemplateModel, srcRow: number, dst: ExcelJS.Worksheet, r: number, dvs: Record<string, ExcelJS.DataValidation>, keep: (dv: ExcelJS.DataValidation) => boolean) {
  const s = t.ws.getRow(srcRow);
  const d = dst.getRow(r);
  if (s.height) d.height = s.height;
  const dstDvs = { model: dvModel(dst) };
  for (let c = 1; c <= Math.max(t.band.lastCol, s.cellCount); c++) {
    const cell = s.getCell(c);
    d.getCell(c).style = clone(cell.style);
    const dv = dvs[`${cell.address}`];
    if (dv && keep(dv)) dstDvs.model[d.getCell(c).address] = clone(dv);
  }
}

async function loadTemplate(buffer: Buffer, profile: ResolvedProfile, sheetName?: string): Promise<{ wb: ExcelJS.Workbook; t: TemplateModel }> {
  const wb = await loadExcel(buffer);
  const candidates = sheetName
    ? wb.worksheets.filter((w) => w.name === sheetName)
    : [...wb.worksheets.filter((w) => w.state === 'visible'), ...wb.worksheets.filter((w) => w.state !== 'visible')];
  if (sheetName && !candidates.length) throw new ChecklistError(`templateSheet "${sheetName}" is not in the template`);
  for (const ws of candidates) {
    const grid = worksheetGrid(ws);
    if (!sheetName && !profileReadsSheet({ ...profile, skipHidden: false }, grid)) continue;
    const band = findHeaderBand(grid, profile.headerMatch);
    if (!band) continue;
    let dataRow = band.bottom + 1;
    let groupRow: number | null = null;
    let groupSpan = 1;
    let foundData = false;
    for (let r = band.bottom + 1; r <= grid.rowCount && (!foundData || groupRow === null); r++) {
      const k = rowKind(grid, r, band);
      if (k === 'data' && !foundData) {
        dataRow = r;
        foundData = true;
      }
      if (k === 'group' && groupRow === null) {
        groupRow = r;
        groupSpan = grid.rows[r]?.[band.firstCol]?.span ?? 1;
      }
    }
    const merges = ((ws.model as { merges?: string[] }).merges ?? []).slice();
    return { wb, t: { ws, band, map: mapColumns(band, profile), dataRow, groupRow, groupSpan, merges } };
  }
  throw new ChecklistError(sheetName ? `templateSheet "${sheetName}": the profile's header row is not found in it` : 'No sheet of the template has the profile\'s header row');
}

// ---- plain sheet (no template) ----

const WIDTHS: Partial<Record<ColumnKey, number>> = { id: 16, screen: 18, role: 12, area: 18, viewpoint: 22, precondition: 30, steps: 40, testData: 24, expected: 40, priority: 10, notes: 30 };
const PLAIN_ORDER: ColumnKey[] = ['id', 'screen', 'role', 'area', 'viewpoint', 'precondition', 'steps', 'testData', 'expected', 'priority'];

function plainHeader(profile: ResolvedProfile): { texts: string[]; widths: number[] } {
  const texts: string[] = [];
  const widths: number[] = [];
  const add = (t: string, w: number) => {
    texts.push(t);
    widths.push(w);
  };
  for (const key of PLAIN_ORDER) for (const t of profile.columns[key] ?? []) add(t, WIDTHS[key] ?? 16);
  profile.runs.forEach((run) => {
    add(run.env ? `${run.result}\n${run.env}` : run.result, 12);
    if (run.tester) add(run.tester, 14);
    if (run.date) add(run.date, 14);
    if (run.note) add(run.note, 24);
    if (run.bug) add(run.bug, 14);
  });
  for (const t of profile.columns.notes ?? []) add(t, WIDTHS.notes!);
  return { texts, widths };
}

function plainSheet(ws: ExcelJS.Worksheet, profile: ResolvedProfile): { band: HeaderBand; map: ColumnMap } {
  const { texts, widths } = plainHeader(profile);
  texts.forEach((t, i) => {
    const cell = ws.getRow(1).getCell(i + 1);
    cell.value = t;
    cell.fill = HEADER_FILL;
    cell.font = { bold: true };
    cell.border = BORDER;
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    ws.getColumn(i + 1).width = widths[i];
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  const headers: string[] = [];
  texts.forEach((t, i) => (headers[i + 1] = t));
  const band: HeaderBand = { top: 1, bottom: 1, headers, firstCol: 1, lastCol: texts.length };
  return { band, map: mapColumns(band, profile) };
}

// ---- build ----

export async function buildChecklist(opts: ExportOptions): Promise<ExportResult> {
  const { profile } = opts;
  if (opts.rows.length > EXPORT_ROWS_MAX) throw new ChecklistError(`At most ${EXPORT_ROWS_MAX} rows per export.`);
  const warnings: string[] = [];
  const warn = (w: string) => {
    if (!warnings.includes(w)) warnings.push(w);
  };
  let wb: ExcelJS.Workbook;
  let template: TemplateModel | null = null;
  if (opts.template) {
    const loaded = await loadTemplate(opts.template, profile, opts.templateSheet);
    template = loaded.t;
    wb = opts.into ? loaded.wb : new ExcelJS.Workbook();
    if (template.map.missing.length) warn(`template: columns not found: ${template.map.missing.join('; ')}`);
  } else {
    if (opts.into) throw new ChecklistError('"into" needs a template.');
    wb = new ExcelJS.Workbook();
  }
  wb.calcProperties = { ...wb.calcProperties, fullCalcOnLoad: true };
  const nameSheet = sheetNamer(wb.worksheets.map((w) => w.name));
  const sheets: string[] = [];
  let written = 0;
  const groups = rowsPerScreen(opts.rows);
  for (const [screen, rows] of groups) {
    if (screen && opts.knownScreens && !opts.knownScreens.has(screen)) warn(`screen ${screen} is not in this project: its rows carry no spec version`);
    if (!screen) warn('rows with no screen were written to a sheet named "Checklist"');
    const wanted = screen || 'Checklist';
    const name = nameSheet(wanted);
    if (name !== wanted) warn(`sheet "${wanted}" already exists: wrote "${name}"`);
    const ws = wb.addWorksheet(name);
    sheets.push(name);
    const version = screen ? (opts.versions.get(screen) ?? null) : null;
    const dataCount = rows.length;
    let band: HeaderBand;
    let map: ColumnMap;
    let styler: ((kind: 'data' | 'group', r: number) => void) | null = null;
    let droppedDropdowns = () => false;
    if (template) {
      band = template.band;
      map = template.map;
      const lastRow = band.bottom + dataCount;
      const { dvs, keep, dropped } = copyTemplate(template, ws, lastRow, !!opts.into);
      droppedDropdowns = dropped;
      const t = template;
      styler = (kind, r) => styleRowLike(t, kind === 'group' && t.groupRow !== null ? t.groupRow : t.dataRow, ws, r, dvs, keep);
    } else {
      ({ band, map } = plainSheet(ws, profile));
    }
    const stampCol = stampColumn(profile, map);
    if (stampCol === null) warn('no reference column (notes) in the profile: rows carry no "Spec v… · AC-…" stamp');
    let r = band.bottom;
    for (const row of rows) {
      r += 1;
      if (isGroup(row)) {
        styler?.('group', r);
        const cell = ws.getRow(r).getCell(band.firstCol);
        cell.value = row.group ?? '';
        if (!template) {
          for (let c = band.firstCol; c <= band.lastCol; c++) {
            const gc = ws.getRow(r).getCell(c);
            gc.fill = SECTION_FILL;
            gc.border = BORDER;
          }
          cell.font = { bold: true };
        }
        const span = template ? template.groupSpan : band.lastCol - band.firstCol + 1;
        if (span > 1) ws.mergeCells(r, band.firstCol, r, band.firstCol + span - 1);
        continue;
      }
      styler?.('data', r);
      const values = rowValues(row, map, stampCol, stampLine(version, row.ac));
      for (const [c, v] of values) ws.getRow(r).getCell(c).value = v;
      if (!template) {
        for (let c = band.firstCol; c <= band.lastCol; c++) {
          const cell = ws.getRow(r).getCell(c);
          cell.border = BORDER;
          cell.alignment = { vertical: 'top', wrapText: true };
        }
        const words = Object.values(profile.resultWord).filter((w): w is string => !!w);
        if (words.length && words.join(',').length < 250 && !words.some((w) => w.includes(','))) {
          for (const run of map.runs) ws.getRow(r).getCell(run.result).dataValidation = { type: 'list', allowBlank: true, formulae: [`"${words.join(',')}"`] };
        }
      }
      written += 1;
    }
    if (droppedDropdowns()) warn('dropdowns that read another sheet were left out (export with "into" to keep the template\'s other sheets)');
    if (!template && band.lastCol > 0) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, r), column: band.lastCol } };
  }
  if (!sheets.length) throw new ChecklistError('No rows to export.');
  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, sheets, rows: written, warnings };
}
