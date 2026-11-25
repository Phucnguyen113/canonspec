// A checklist file read into plain grids: one per sheet, cell text as a person sees it. xlsx
// through exceljs (rich text joined, formula results, hyperlink text, real dates kept as dates,
// merged cells resolved), csv as one sheet named after the file. Pure: no database.
import ExcelJS from 'exceljs';
import { ChecklistError } from './profile';

export interface GridCell {
  text: string;
  /** A real date cell: the calendar day, at UTC midnight. */
  date?: Date;
  /** The value came from a formula (an ID like =ROW()-9 is not content someone typed). */
  formula?: boolean;
  /** Part of a merged range but not its top-left cell. A slave in the master's column carries the
   * master's text (a vertically merged "Big item"); any other slave has no text. */
  slave?: { row: number; col: number };
  /** Top-left cell of a merged range that spans this many columns (> 1). */
  span?: number;
}

export interface SheetGrid {
  name: string;
  hidden: boolean;
  /** 1-based: rows[r][c]; missing = empty. */
  rows: (GridCell | undefined)[][];
  rowCount: number;
  colCount: number;
}

export const MAX_FILE_BYTES = 14 * 1024 * 1024;
const MAX_CELL_TEXT = 10_000;

export function cellAt(grid: SheetGrid, r: number, c: number): GridCell | undefined {
  return grid.rows[r]?.[c];
}

export function textAt(grid: SheetGrid, r: number, c: number): string {
  return grid.rows[r]?.[c]?.text ?? '';
}

export type FileKind = 'xlsx' | 'csv';

export function fileKind(fileName: string): FileKind {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) return 'xlsx';
  if (lower.endsWith('.csv')) return 'csv';
  throw new ChecklistError('fileName must end in .xlsx or .csv');
}

export const baseName = (fileName: string) => (fileName.split(/[\\/]/).pop() ?? fileName).replace(/\.[^.]+$/, '') || 'Sheet1';

const dayOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

function numberText(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(12)));
}

/** The text a person sees for an exceljs cell value. */
export function valueText(value: ExcelJS.CellValue | undefined): { text: string; date?: Date; formula?: boolean } {
  if (value === null || value === undefined) return { text: '' };
  if (typeof value === 'string') return { text: value };
  if (typeof value === 'number') return { text: numberText(value) };
  if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE' };
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return { text: '' };
    const day = dayOf(value);
    return { text: isoDay(day), date: day };
  }
  const v = value as unknown as Record<string, unknown>;
  if (Array.isArray(v.richText)) return { text: (v.richText as { text?: string }[]).map((r) => r.text ?? '').join('') };
  if ('formula' in v || 'sharedFormula' in v) {
    const inner = valueText(v.result as ExcelJS.CellValue | undefined);
    return { ...inner, formula: true };
  }
  if ('hyperlink' in v) return valueText(v.text as ExcelJS.CellValue);
  if ('error' in v) return { text: '' };
  if ('text' in v) return valueText(v.text as ExcelJS.CellValue);
  return { text: '' };
}

export async function loadExcel(buffer: Buffer): Promise<ExcelJS.Workbook> {
  if (buffer.length > MAX_FILE_BYTES) throw new ChecklistError('The file is larger than 14 MB.');
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new ChecklistError('This is not an .xlsx file that can be read.');
  }
  return wb;
}

export function worksheetGrid(ws: ExcelJS.Worksheet): SheetGrid {
  const rows: (GridCell | undefined)[][] = [];
  let rowCount = 0;
  let colCount = 0;
  ws.eachRow({ includeEmpty: false }, (row, r) => {
    const out: (GridCell | undefined)[] = [];
    row.eachCell({ includeEmpty: false }, (cell, c) => {
      let gc: GridCell;
      if (cell.type === ExcelJS.ValueType.Merge) {
        const master = cell.master;
        const own = master.col === cell.col ? valueText(master.value) : { text: '' };
        gc = { text: own.text.slice(0, MAX_CELL_TEXT), ...(own.date ? { date: own.date } : {}), slave: { row: Number(master.row), col: Number(master.col) } };
      } else {
        const v = valueText(cell.value);
        gc = { text: v.text.slice(0, MAX_CELL_TEXT), ...(v.date ? { date: v.date } : {}), ...(v.formula ? { formula: true } : {}) };
      }
      if (gc.text === '' && !gc.slave) return;
      out[c] = gc;
      if (c > colCount) colCount = c;
    });
    if (out.length) {
      rows[r] = out;
      rowCount = r;
    }
  });
  // Spans of merge masters (a group row merged across the table), from the slaves on their row.
  rows.forEach((cells, r) =>
    cells?.forEach((cell, c) => {
      if (!cell?.slave || cell.slave.row !== r) return;
      const master = rows[r]?.[cell.slave.col];
      if (master && !master.slave) master.span = Math.max(master.span ?? 1, c - cell.slave.col + 1);
    }),
  );
  return { name: ws.name, hidden: ws.state !== 'visible', rows, rowCount, colCount };
}

export function colNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function colLetter(n: number): string {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// ---- CSV ----

function detectDelimiter(text: string): string {
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const counts = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length] as const);
  return counts.sort((a, b) => b[1] - a[1])[0]![0];
}

/** RFC 4180: quoted fields may hold the delimiter, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const delim = detectDelimiter(src);
  const out: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === delim) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      out.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    out.push(row);
  }
  return out;
}

export function serializeCsv(rows: string[][]): string {
  const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

export function csvGrid(name: string, table: string[][]): SheetGrid {
  const rows: (GridCell | undefined)[][] = [];
  let rowCount = 0;
  let colCount = 0;
  table.forEach((cells, i) => {
    const out: (GridCell | undefined)[] = [];
    cells.forEach((text, j) => {
      if (text.trim() === '') return;
      out[j + 1] = { text: text.slice(0, MAX_CELL_TEXT) };
      colCount = Math.max(colCount, j + 1);
    });
    if (out.length) {
      rows[i + 1] = out;
      rowCount = i + 1;
    }
  });
  return { name, hidden: false, rows, rowCount, colCount };
}

export function decodeCsv(buffer: Buffer): string {
  if (buffer.length > MAX_FILE_BYTES) throw new ChecklistError('The file is larger than 14 MB.');
  return buffer.toString('utf8');
}

/** Every sheet of the file, in workbook order. */
export async function readGrids(buffer: Buffer, fileName: string): Promise<SheetGrid[]> {
  if (fileKind(fileName) === 'csv') return [csvGrid(baseName(fileName), parseCsv(decodeCsv(buffer)))];
  const wb = await loadExcel(buffer);
  return wb.worksheets.map(worksheetGrid);
}
