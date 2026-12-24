// Reads the client's copy of the Q&A sheet (compose-qa-workbook.ts) and records the answers they
// filled in. Columns are found by the hidden key row, so a client who adds, moves or renames
// columns does not break it; a sheet without that row is refused rather than guessed at.
import 'server-only';
import * as XLSX from 'xlsx';
import { prisma } from '@/lib/prisma';
import type { LocMap } from '@canonspec/shared';
import { QA_KEYS } from '@/lib/export/excel/compose-qa-workbook';
import { answerQuestionCore, QUESTION_CODE_PATTERN, questionCodeLabel, QuestionError, resolveQuestionCode } from './core';

export interface ParsedAnswer {
  /** The code cell as written: `Q-3`, or an imported question's key `sc0101/Q13`. */
  code: string;
  answer: string;
  answeredBy: string | null;
  answeredAt: Date | null;
}

const KEY_SCAN_ROWS = 30;
const MAX_BYTES = 10 * 1024 * 1024;

function toDate(value: unknown): Date | null {
  // Noon of that calendar day: a date cell has no time zone, and midnight would show as the day
  // before anywhere west of the reader that produced it.
  if (value instanceof Date && !Number.isNaN(value.getTime())) return new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12);
  if (typeof value === 'number' && value > 20000 && value < 80000) {
    // An Excel serial day the reader did not convert.
    return new Date(Math.round((value - 25569) * 86400 * 1000));
  }
  if (typeof value === 'string') {
    const m = /^\s*(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})/.exec(value);
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  }
  return null;
}

const text = (value: unknown) => (value == null ? '' : value instanceof Date ? '' : String(value)).trim();

/** Every row with a question code (`Q-n` or an imported key) and a non-empty answer, from every sheet that carries the key row. */
export function parseAnswerWorkbook(buffer: Buffer): ParsedAnswer[] {
  if (buffer.length > MAX_BYTES) throw new QuestionError('The file is larger than 10 MB.');
  let book: XLSX.WorkBook;
  try {
    book = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  } catch {
    throw new QuestionError('This is not an Excel file that can be read.');
  }
  const out: ParsedAnswer[] = [];
  let found = false;
  for (const name of book.SheetNames) {
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name]!, { header: 1, defval: null, raw: true });
    const keyRowIndex = rows.slice(0, KEY_SCAN_ROWS).findIndex((r) => Array.isArray(r) && r.some((v) => v === QA_KEYS.no));
    if (keyRowIndex === -1) continue;
    found = true;
    const keys = rows[keyRowIndex] as unknown[];
    const col = (key: string) => keys.findIndex((v) => v === key);
    const [cNo, cAnswer, cBy, cAt] = [col(QA_KEYS.no), col(QA_KEYS.answer), col(QA_KEYS.answeredBy), col(QA_KEYS.answeredAt)];
    if (cAnswer === -1) continue;
    for (const row of rows.slice(keyRowIndex + 1)) {
      if (!Array.isArray(row)) continue;
      const code = text(row[cNo]);
      const answer = text(row[cAnswer]);
      if (!QUESTION_CODE_PATTERN.test(code) || !answer) continue;
      out.push({
        code,
        answer,
        answeredBy: cBy === -1 ? null : text(row[cBy]) || null,
        answeredAt: cAt === -1 ? null : toDate(row[cAt]),
      });
    }
  }
  if (!found) throw new QuestionError('No Q&A sheet found in this file: export the Q&A sheet from Canonspec and have the answers filled in there.');
  return out;
}

export interface ImportAnswersResult {
  /** Codes whose answer was recorded or changed. */
  updated: string[];
  /** Codes whose answer in the file is the one already recorded. */
  unchanged: string[];
  /** Codes in the file that are not questions of this project. */
  unknown: string[];
  /** Codes that were closed and whose answer the client changed: back to answered, since what the
   * team did with the old answer may no longer hold. Also listed in `updated`. */
  reopened: string[];
}

/** Records every answer in the file in the project's primary language. Callers authorize (editor) first. */
export async function importAnswersCore(projectId: string, buffer: Buffer): Promise<ImportAnswersResult> {
  const parsed = parseAnswerWorkbook(buffer);
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { primaryLanguage: true } });
  if (!project) throw new QuestionError('unknown project id');
  const lang = project.primaryLanguage;
  const questions = await prisma.question.findMany({
    where: { projectId },
    select: { id: true, number: true, externalKey: true, answer: true, answeredBy: true, status: true },
  });
  const byId = new Map(questions.map((q) => [q.id, q]));
  const result: ImportAnswersResult = { updated: [], unchanged: [], unknown: [], reopened: [] };
  for (const p of parsed) {
    const hit = resolveQuestionCode(questions, p.code);
    const q = 'id' in hit ? byId.get(hit.id) : undefined;
    if (!q) {
      result.unknown.push(p.code);
      continue;
    }
    const code = questionCodeLabel(q);
    const current = ((q.answer ?? {}) as LocMap)[lang]?.trim() ?? '';
    if (current === p.answer && (q.answeredBy ?? null) === p.answeredBy) {
      result.unchanged.push(code);
      continue;
    }
    await answerQuestionCore(projectId, q.id, { answer: { [lang]: p.answer }, answeredBy: p.answeredBy, answeredAt: p.answeredAt });
    result.updated.push(code);
    // answerQuestionCore keeps a closed question closed (a correction typed by the team). A client
    // who changes an answer the team already acted on is different: the resolution may be wrong now.
    if (q.status === 'closed' && current !== p.answer) {
      await prisma.question.update({ where: { id: q.id }, data: { status: 'answered' } });
      result.reopened.push(code);
    }
  }
  return result;
}
