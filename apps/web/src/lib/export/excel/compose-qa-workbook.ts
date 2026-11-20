// 質問管理表: the Q&A sheet the BrSE sends the client and gets back with the answers filled in.
// Pure, like the other composers. The answer, answered-by and answered-on cells are yellow (the
// usual "fill in here" convention); a hidden row of column keys above the header lets the import
// (lib/questions/import-answers.ts) find each column even after the client inserts or moves
// columns, or translates the header.
import ExcelJS from 'exceljs';
import { languageTag, type WorkbookLabels } from './labels';
import { BORDER, LANDSCAPE_FIT, TITLE_FONT, styleHeaderCell } from './sheet-style';
import { formatDate, formatDateTime, languageOrder } from './compose-spec-workbook';

export const QA_SHEET = 'QA';
export const QA_KEY_ROW = 5;
export const QA_HEADER_ROW = 6;

export const QA_KEYS = {
  no: 'qa:no',
  answer: 'qa:answer',
  answeredBy: 'qa:answeredBy',
  answeredAt: 'qa:answeredAt',
} as const;

export interface QaRow {
  code: string;
  screenCode: string | null;
  screenName: string | null;
  /** "#3 金額" */
  item: string | null;
  priority: string;
  status: string;
  askedAt: Date;
  question: Record<string, string>;
  /** In the answer language (the project's primary language). */
  answer: string;
  answeredBy: string | null;
  answeredAt: Date | null;
  resolution: string | null;
}

export interface QaWorkbookData {
  projectName: string;
  languages: string[];
  primaryLanguage: string;
  exportedAt: Date;
  rows: QaRow[];
}

const INPUT_FILL: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7CC' } };

export function composeQaWorkbook(data: QaWorkbookData, labels: WorkbookLabels): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Canonspec';
  wb.created = data.exportedAt;
  const ws = wb.addWorksheet(QA_SHEET, { views: [{ state: 'frozen', ySplit: QA_HEADER_ROW, xSplit: 1 }] });
  // `languages` may leave out the primary language (a sheet for a client who reads only another one).
  const order = languageOrder(data.languages, data.primaryLanguage).filter((l) => data.languages.includes(l));

  ws.getCell('A1').value = labels.qaBookTitle;
  ws.getCell('A1').font = TITLE_FONT;
  ws.getCell('A2').value = `${labels.project}: ${data.projectName}`;
  ws.getCell('A3').value = `${labels.exportedAt}: ${formatDateTime(data.exportedAt)}`;
  ws.getCell('A4').value = labels.qaNote;
  ws.getCell('A4').font = { bold: true, color: { argb: 'FF9A6700' } };

  const cols: { key: string; label: string; width: number; input?: boolean }[] = [
    { key: QA_KEYS.no, label: labels.colNo, width: 7 },
    { key: 'qa:screen', label: labels.colScreenId, width: 12 },
    { key: 'qa:screenName', label: labels.colScreenName, width: 18 },
    { key: 'qa:item', label: labels.colTarget, width: 18 },
    { key: 'qa:priority', label: labels.colPriority, width: 8 },
    { key: 'qa:status', label: labels.colStatus, width: 10 },
    { key: 'qa:asked', label: labels.colAsked, width: 11 },
    ...order.map((lang) => ({ key: `qa:q:${lang}`, label: `${labels.colQuestion} (${languageTag(lang)})`, width: 44 })),
    { key: QA_KEYS.answer, label: labels.colAnswer, width: 44, input: true },
    { key: QA_KEYS.answeredBy, label: labels.colAnsweredBy, width: 12, input: true },
    { key: QA_KEYS.answeredAt, label: labels.colAnsweredAt, width: 12, input: true },
    { key: 'qa:resolution', label: labels.colResolution, width: 28 },
  ];
  const keyRow = ws.getRow(QA_KEY_ROW);
  const header = ws.getRow(QA_HEADER_ROW);
  cols.forEach((c, i) => {
    keyRow.getCell(i + 1).value = c.key;
    styleHeaderCell(header.getCell(i + 1), c.label);
    ws.getColumn(i + 1).width = c.width;
  });
  keyRow.hidden = true;

  if (data.rows.length === 0) ws.getCell(QA_HEADER_ROW + 1, 1).value = labels.noQuestions;
  data.rows.forEach((q, r) => {
    const row = ws.getRow(QA_HEADER_ROW + 1 + r);
    const values: Record<string, string | Date | null> = {
      [QA_KEYS.no]: q.code,
      'qa:screen': q.screenCode ?? '',
      'qa:screenName': q.screenName ?? labels.projectWide,
      'qa:item': q.item ?? '',
      'qa:priority': labels.priority[q.priority] ?? q.priority,
      'qa:status': labels.questionStatus[q.status] ?? q.status,
      'qa:asked': formatDate(q.askedAt),
      [QA_KEYS.answer]: q.answer,
      [QA_KEYS.answeredBy]: q.answeredBy ?? '',
      [QA_KEYS.answeredAt]: q.answeredAt ? formatDate(q.answeredAt) : '',
      'qa:resolution': q.resolution ?? '',
      ...Object.fromEntries(order.map((lang) => [`qa:q:${lang}`, q.question[lang] ?? ''])),
    };
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1);
      cell.value = values[c.key] ?? '';
      cell.border = BORDER;
      cell.alignment = { vertical: 'top', wrapText: true };
      if (c.input) cell.fill = INPUT_FILL;
      if (c.key === 'qa:priority' && q.priority === 'high') cell.font = { bold: true, color: { argb: 'FFC62828' } };
    });
  });
  ws.pageSetup = LANDSCAPE_FIT;
  return wb;
}
