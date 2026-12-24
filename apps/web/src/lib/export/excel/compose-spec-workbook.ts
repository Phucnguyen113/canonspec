// 画面設計書 workbook: the screen spec as the client receives it in offshore work -- an Excel
// book with an index sheet, one sheet per screen and a change history. Pure: takes plain data
// (loaded by load-workbook-data.ts) and returns an ExcelJS workbook, so the layout is testable
// without a database.
//
// The item table keeps the Excel importer's column labels (packages/shared/parse.ts), so a sheet
// exported here imports back into a project: ID and Logic (XX) on the upper header row, Name /
// Type / the five validation columns on the lower one, a section row = a 1-2 letter ID with no
// type, an item row = a numeric ID with a name.
import ExcelJS from 'exceljs';
import { logicColumnLabel, type WorkbookLabels } from './labels';
import { BORDER, HEADER_FILL, LANDSCAPE_FIT, SECTION_FILL, TITLE_FONT, sheetNamer, styleHeaderCell, type SheetNamer } from './sheet-style';

export interface WorkbookDesign {
  label: string;
  /** PNG with the badge overlay already drawn. */
  png: Buffer;
  width: number;
  height: number;
}

export interface WorkbookItem {
  badge: number;
  /** The ID written in an imported spec (`B6`); shown in the first column instead of the badge number. */
  externalKey?: string;
  /** Index into the screen's `sections`, or null for an item outside any section. */
  sectionIndex: number | null;
  name: Record<string, string>;
  type: string;
  required: boolean;
  min?: string;
  max?: string;
  default?: string;
  format?: string;
  /** Plain text per language (refs already turned into labels). */
  logic: Record<string, string>;
}

export interface WorkbookRule {
  /** "BR-3" */
  code: string;
  name: Record<string, string>;
  logic: Record<string, string>;
}

export interface WorkbookScreen {
  code: string;
  name: string;
  status: string;
  /** Latest screen version number, null when the screen has none yet. */
  version: number | null;
  /** Latest version's time; null when the screen has no version yet. */
  updatedAt: Date | null;
  designs: WorkbookDesign[];
  sections: { code: string; name: Record<string, string> }[];
  items: WorkbookItem[];
  rules: WorkbookRule[];
}

export interface WorkbookHistoryRow {
  date: Date;
  screenCode: string;
  screenName: string;
  version: number;
  author: string;
  reason: string;
  changeRequest?: string;
}

export interface SpecWorkbookData {
  projectName: string;
  /** Project languages in display order; the first ones also order the Name cell's lines. */
  languages: string[];
  primaryLanguage: string;
  exportedAt: Date;
  screens: WorkbookScreen[];
  history: WorkbookHistoryRow[];
}

// Sheet names the importer's picker already treats as reference sheets, so a re-import never
// offers them as a screen.
export const SCREEN_LIST_SHEET = 'Screen_List';
export const HISTORY_SHEET = 'History of changes';

const PX_PER_ROW = 20; // 15pt rows
const SECTION_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** A section's ID cell: the importer only reads 1-2 letters as a section, so codes become A, B, … AA. */
export function sectionLetter(index: number): string {
  if (index < 26) return SECTION_LETTERS[index]!;
  const first = Math.floor(index / 26) - 1;
  return `${SECTION_LETTERS[first % 26]}${SECTION_LETTERS[index % 26]}`;
}

/** Name cell: one line per language, primary language first; languages with no text are left out. */
export function nameLines(name: Record<string, string>, order: string[]): string {
  const lines = order.map((lang) => (name[lang] ?? '').trim()).filter((line) => line.length > 0);
  return [...new Set(lines)].join('\n');
}

export function languageOrder(languages: string[], primary: string): string[] {
  return [primary, ...languages.filter((l) => l !== primary)];
}

export function formatDate(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}/${p(date.getMonth() + 1)}/${p(date.getDate())}`;
}

export function formatDateTime(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${formatDate(date)} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

export function composeSpecWorkbook(data: SpecWorkbookData, labels: WorkbookLabels): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Canonspec';
  wb.created = data.exportedAt;
  const order = languageOrder(data.languages, data.primaryLanguage);
  const namer = sheetNamer([SCREEN_LIST_SHEET, HISTORY_SHEET]);
  const screenSheets = data.screens.map((s) => namer(s.code));

  addScreenList(wb, data, labels, screenSheets);
  data.screens.forEach((screen, i) => addScreenSheet(wb, screenSheets[i]!, screen, data, labels, order));
  addHistory(wb, data, labels);
  return wb;
}

function addTitle(ws: ExcelJS.Worksheet, title: string, data: SpecWorkbookData, labels: WorkbookLabels) {
  ws.getCell('A1').value = title;
  ws.getCell('A1').font = TITLE_FONT;
  ws.getCell('A2').value = `${labels.project}: ${data.projectName}`;
  ws.getCell('A3').value = `${labels.exportedAt}: ${formatDateTime(data.exportedAt)}`;
}

function addScreenList(wb: ExcelJS.Workbook, data: SpecWorkbookData, labels: WorkbookLabels, sheets: string[]) {
  const ws = wb.addWorksheet(SCREEN_LIST_SHEET, { views: [{ state: 'frozen', ySplit: 5 }] });
  addTitle(ws, `${labels.specBookTitle} — ${labels.screenList}`, data, labels);
  const header = [labels.colNo, labels.colScreenId, labels.colScreenName, labels.colStatus, labels.colItems, labels.colRules, labels.colVersion, labels.colUpdatedAt];
  const row = ws.getRow(5);
  header.forEach((h, i) => styleHeaderCell(row.getCell(i + 1), h));
  data.screens.forEach((screen, i) => {
    const r = ws.getRow(6 + i);
    r.getCell(1).value = i + 1;
    r.getCell(2).value = { text: screen.code, hyperlink: `#'${sheets[i]}'!A1` };
    r.getCell(2).font = { color: { argb: 'FF1E5AA8' }, underline: true };
    r.getCell(3).value = screen.name;
    r.getCell(4).value = labels.status[screen.status] ?? screen.status;
    r.getCell(5).value = screen.items.length;
    r.getCell(6).value = screen.rules.length;
    r.getCell(7).value = screen.version ?? '-';
    r.getCell(8).value = screen.updatedAt ? formatDate(screen.updatedAt) : '-';
    for (let c = 1; c <= header.length; c++) r.getCell(c).border = BORDER;
  });
  [6, 18, 36, 12, 8, 12, 8, 14].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.pageSetup = LANDSCAPE_FIT;
}

function addScreenSheet(
  wb: ExcelJS.Workbook,
  sheetName: string,
  screen: WorkbookScreen,
  data: SpecWorkbookData,
  labels: WorkbookLabels,
  order: string[],
) {
  const ws = wb.addWorksheet(sheetName);
  const logicLangs = data.languages;
  const lastCol = 8 + logicLangs.length;
  [6, 28, 12, 10, 9, 11, 12, 16, ...logicLangs.map(() => 56)].forEach((w, i) => (ws.getColumn(i + 1).width = w));

  ws.getCell('A1').value = labels.specBookTitle;
  ws.getCell('A1').font = TITLE_FONT;
  const meta: [string, string | number][] = [
    [labels.screenId, screen.code],
    [labels.screenName, screen.name],
    [labels.colStatus, labels.status[screen.status] ?? screen.status],
    [labels.version, screen.version ?? '-'],
    [labels.exportedAt, formatDateTime(data.exportedAt)],
  ];
  meta.forEach(([k, v], i) => {
    const r = ws.getRow(2 + i);
    r.getCell(1).value = k;
    ws.mergeCells(2 + i, 1, 2 + i, 2);
    r.getCell(1).fill = HEADER_FILL;
    r.getCell(1).font = { bold: true };
    r.getCell(3).value = v;
    ws.mergeCells(2 + i, 3, 2 + i, 8);
    r.getCell(1).border = BORDER;
    r.getCell(3).border = BORDER;
  });
  let row = 2 + meta.length + 1;

  // ---- designs, with the same badge numbers as the table below
  ws.getCell(row, 1).value = `■ ${labels.designs}`;
  ws.getCell(row, 1).font = { bold: true, size: 12 };
  row += 1;
  if (screen.designs.length === 0) {
    ws.getCell(row, 1).value = labels.noDesign;
    row += 2;
  }
  for (const design of screen.designs) {
    ws.getCell(row, 1).value = design.label;
    ws.getCell(row, 1).font = { italic: true };
    row += 1;
    const imageId = wb.addImage({ base64: design.png.toString('base64'), extension: 'png' });
    const rows = Math.ceil(design.height / PX_PER_ROW) + 1;
    for (let r = row; r < row + rows; r++) ws.getRow(r).height = 15;
    ws.addImage(imageId, { tl: { col: 0, row: row - 1 }, ext: { width: design.width, height: design.height } });
    row += rows + 1;
  }

  // ---- item table (importer-compatible header)
  ws.getCell(row, 1).value = `■ ${labels.items}`;
  ws.getCell(row, 1).font = { bold: true, size: 12 };
  row += 1;
  const upper = ws.getRow(row);
  const lower = ws.getRow(row + 1);
  styleHeaderCell(upper.getCell(1), 'ID');
  ws.mergeCells(row, 1, row + 1, 1);
  styleHeaderCell(upper.getCell(2), '');
  styleHeaderCell(upper.getCell(3), '');
  styleHeaderCell(lower.getCell(2), 'Name');
  styleHeaderCell(lower.getCell(3), 'Type');
  styleHeaderCell(upper.getCell(4), labels.validation);
  ws.mergeCells(row, 4, row, 8);
  ['Required', 'Min', 'Max', 'Default', 'Format/Placeholder'].forEach((h, i) => styleHeaderCell(lower.getCell(4 + i), h));
  logicLangs.forEach((lang, i) => {
    styleHeaderCell(upper.getCell(9 + i), logicColumnLabel(lang));
    ws.mergeCells(row, 9 + i, row + 1, 9 + i);
  });
  row += 2;

  const bySection = new Map<number | null, WorkbookItem[]>();
  for (const item of screen.items) {
    const list = bySection.get(item.sectionIndex) ?? [];
    list.push(item);
    bySection.set(item.sectionIndex, list);
  }
  const writeItem = (item: WorkbookItem) => {
    const r = ws.getRow(row);
    // A keyed export does not re-import by key: the Excel importer reads only numeric item numbers.
    r.getCell(1).value = item.externalKey || item.badge;
    r.getCell(2).value = nameLines(item.name, order);
    r.getCell(3).value = item.type;
    r.getCell(4).value = item.required ? '○' : '';
    r.getCell(5).value = item.min ?? '';
    r.getCell(6).value = item.max ?? '';
    r.getCell(7).value = item.default ?? '';
    r.getCell(8).value = item.format ?? '';
    logicLangs.forEach((lang, i) => (r.getCell(9 + i).value = item.logic[lang] ?? ''));
    for (let c = 1; c <= lastCol; c++) {
      r.getCell(c).border = BORDER;
      r.getCell(c).alignment = { vertical: 'top', wrapText: true, horizontal: c === 1 || c === 4 ? 'center' : undefined };
    }
    row += 1;
  };
  for (const item of bySection.get(null) ?? []) writeItem(item);
  screen.sections.forEach((section, index) => {
    const items = bySection.get(index) ?? [];
    if (items.length === 0) return;
    const r = ws.getRow(row);
    r.getCell(1).value = sectionLetter(index);
    r.getCell(2).value = nameLines(section.name, order);
    for (let c = 1; c <= lastCol; c++) {
      r.getCell(c).fill = SECTION_FILL;
      r.getCell(c).border = BORDER;
      r.getCell(c).font = { bold: true };
      r.getCell(c).alignment = { vertical: 'top', wrapText: true };
    }
    row += 1;
    items.forEach(writeItem);
  });

  // ---- business rules
  if (screen.rules.length > 0) {
    row += 1;
    ws.getCell(row, 1).value = `■ ${labels.rules}`;
    ws.getCell(row, 1).font = { bold: true, size: 12 };
    row += 1;
    const h = ws.getRow(row);
    styleHeaderCell(h.getCell(1), labels.ruleCode);
    styleHeaderCell(h.getCell(2), labels.ruleName);
    ws.mergeCells(row, 2, row, 8);
    logicLangs.forEach((lang, i) => styleHeaderCell(h.getCell(9 + i), logicColumnLabel(lang)));
    row += 1;
    for (const rule of screen.rules) {
      const r = ws.getRow(row);
      r.getCell(1).value = rule.code;
      r.getCell(2).value = nameLines(rule.name, order);
      ws.mergeCells(row, 2, row, 8);
      logicLangs.forEach((lang, i) => (r.getCell(9 + i).value = rule.logic[lang] ?? ''));
      for (let c = 1; c <= lastCol; c++) {
        r.getCell(c).border = BORDER;
        r.getCell(c).alignment = { vertical: 'top', wrapText: true };
      }
      row += 1;
    }
  }
  ws.pageSetup = LANDSCAPE_FIT;
}

function addHistory(wb: ExcelJS.Workbook, data: SpecWorkbookData, labels: WorkbookLabels) {
  const ws = wb.addWorksheet(HISTORY_SHEET, { views: [{ state: 'frozen', ySplit: 5 }] });
  addTitle(ws, `${labels.specBookTitle} — ${labels.history}`, data, labels);
  const header = [labels.colDate, labels.colScreenId, labels.colScreenName, labels.colVersion, labels.colAuthor, labels.colReason, labels.colChangeRequest];
  header.forEach((h, i) => styleHeaderCell(ws.getRow(5).getCell(i + 1), h));
  if (data.history.length === 0) ws.getCell('A6').value = labels.noHistory;
  data.history.forEach((entry, i) => {
    const r = ws.getRow(6 + i);
    r.getCell(1).value = formatDate(entry.date);
    r.getCell(2).value = entry.screenCode;
    r.getCell(3).value = entry.screenName;
    r.getCell(4).value = entry.version;
    r.getCell(5).value = entry.author;
    r.getCell(6).value = entry.reason || (entry.version === 1 ? labels.created : '');
    r.getCell(7).value = entry.changeRequest ?? '';
    for (let c = 1; c <= header.length; c++) {
      r.getCell(c).border = BORDER;
      r.getCell(c).alignment = { vertical: 'top', wrapText: true };
    }
  });
  [12, 14, 28, 6, 16, 60, 14].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.pageSetup = LANDSCAPE_FIT;
}

export type { SheetNamer };
