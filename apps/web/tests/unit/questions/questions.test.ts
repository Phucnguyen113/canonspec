// Q&A with the client (2026-11-20-offshore-pivot-design, part 2): numbering, targets, status moves,
// and the Excel round trip (export the sheet, the client fills it in, import the answers).
import { beforeEach, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { prisma } from '@/lib/prisma';
import {
  answerQuestionCore,
  createQuestionsCore,
  listQuestionsCore,
  openQuestionLines,
  screenQuestionLines,
  parseQuestionCode,
  QuestionError,
  setQuestionStatusCore,
} from '@/lib/questions/core';
import { importAnswersCore, parseAnswerWorkbook } from '@/lib/questions/import-answers';
import { buildWorkbook, WorkbookOptionError } from '@/lib/export/excel/build-workbook';
import { QA_SHEET } from '@/lib/export/excel/compose-qa-workbook';
import { createTestNode, createTestProject, createTestScreen, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const author = (id: string) => ({ actorId: id, via: 'agent' as const });

async function seed() {
  const user = await createTestUser();
  const project = await createTestProject({ name: '経費精算' });
  await prisma.project.update({ where: { id: project.id }, data: { languages: ['ja', 'vi'], primaryLanguage: 'ja' } });
  const screen = await createTestScreen(project.id, { screenId: 'EXP_001', name: '経費申請登録' });
  const node = await createTestNode(screen.id, { badgeNumber: 3, itemName: { ja: '金額', vi: 'Số tiền' } });
  const other = await createTestProject();
  const otherScreen = await createTestScreen(other.id);
  return { user, project, screen, node, otherScreen };
}

/** Fills the yellow cells of an exported Q&A sheet the way a client would, after inserting a column. */
async function clientFills(buffer: Buffer, answers: Record<string, [string, string, Date | string]>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  const ws = wb.getWorksheet(QA_SHEET)!;
  ws.spliceColumns(3, 0, []);
  const keys = ws.getRow(5).values as unknown[];
  const col = (k: string) => keys.indexOf(k);
  for (let r = 7; r <= ws.rowCount; r++) {
    const code = String(ws.getRow(r).getCell(col('qa:no')).value);
    const a = answers[code];
    if (!a) continue;
    ws.getRow(r).getCell(col('qa:answer')).value = a[0];
    ws.getRow(r).getCell(col('qa:answeredBy')).value = a[1];
    ws.getRow(r).getCell(col('qa:answeredAt')).value = a[2];
  }
  ws.getRow(6).getCell(col('qa:answer')).value = 'ご回答';
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('questions core', () => {
  beforeEach(resetUnitTestDb);

  it('numbers Q-n per project, derives the screen from an item, and keeps only the project\'s languages', async () => {
    const { user, project, screen, node } = await seed();
    const created = await createQuestionsCore(author(user.id), project.id, [
      { body: { ja: '税込？', vi: 'Gồm thuế?' }, nodeId: node.id, priority: 'high' },
      { body: { ja: '全体の質問' } },
    ]);
    expect(created.map((q) => [q.code, q.status, q.priority, q.screen?.code ?? null, q.item?.code ?? null])).toEqual([
      ['Q-1', 'open', 'high', 'EXP_001', '#3'],
      ['Q-2', 'open', 'normal', null, null],
    ]);
    const [third] = await createQuestionsCore(author(user.id), project.id, [{ body: { ja: '画面の質問' }, screenId: screen.id }]);
    expect(third!.code).toBe('Q-3');
    await expect(createQuestionsCore(author(user.id), project.id, [{ body: { en: 'x' } }])).rejects.toThrow(/not one of this project's languages/);
    await expect(createQuestionsCore(author(user.id), project.id, [{ body: { ja: '  ' } }])).rejects.toThrow(/at least one language/);
  });

  it('refuses a screen or item of another project, and writes nothing from a failing batch', async () => {
    const { user, project, otherScreen } = await seed();
    await expect(
      createQuestionsCore(author(user.id), project.id, [{ body: { ja: 'ok' } }, { body: { ja: 'x' }, screenId: otherScreen.id }]),
    ).rejects.toThrow('items[1]: screenId is not a screen of this project. Nothing was written.');
    expect(await listQuestionsCore(project.id)).toEqual([]);
  });

  it('open -> answered -> closed, reopen returns to answered; an answer on a closed question keeps it closed', async () => {
    const { user, project } = await seed();
    const [q] = await createQuestionsCore(author(user.id), project.id, [{ body: { ja: 'q' } }]);
    const answered = await answerQuestionCore(project.id, q!.id, { answer: { ja: '税込です' }, answeredBy: '佐藤' });
    expect([answered.status, answered.answer, answered.answeredBy]).toEqual(['answered', { ja: '税込です' }, '佐藤']);
    const translated = await answerQuestionCore(project.id, q!.id, { answer: { vi: 'Gồm thuế' }, answeredBy: '佐藤' });
    expect(translated.answer).toEqual({ ja: '税込です', vi: 'Gồm thuế' });
    const closed = await setQuestionStatusCore(project.id, q!.id, { status: 'closed', resolution: '#3 updated' });
    expect([closed.status, closed.resolution]).toEqual(['closed', '#3 updated']);
    expect((await answerQuestionCore(project.id, q!.id, { answer: { ja: '訂正' } })).status).toBe('closed');
    expect((await setQuestionStatusCore(project.id, q!.id, { status: 'open' })).status).toBe('answered');
    const [unanswered] = await createQuestionsCore(author(user.id), project.id, [{ body: { ja: 'q2' } }]);
    await setQuestionStatusCore(project.id, unanswered!.id, { status: 'closed', resolution: 'withdrawn' });
    expect((await setQuestionStatusCore(project.id, unanswered!.id, { status: 'open' })).status).toBe('open');
  });

  it('closing needs a resolution, given now or kept from an earlier close', async () => {
    const { user, project } = await seed();
    const [q] = await createQuestionsCore(author(user.id), project.id, [{ body: { ja: 'q' } }]);
    await answerQuestionCore(project.id, q!.id, { answer: { ja: 'はい' } });
    await expect(setQuestionStatusCore(project.id, q!.id, { status: 'closed' })).rejects.toThrow(/needs a resolution/);
    await expect(setQuestionStatusCore(project.id, q!.id, { status: 'closed', resolution: '   ' })).rejects.toThrow(/needs a resolution/);
    expect((await listQuestionsCore(project.id))[0]!.status).toBe('answered');
    await setQuestionStatusCore(project.id, q!.id, { status: 'closed', resolution: 'no spec change: confirms #3' });
    await setQuestionStatusCore(project.id, q!.id, { status: 'open' });
    const again = await setQuestionStatusCore(project.id, q!.id, { status: 'closed' });
    expect([again.status, again.resolution]).toEqual(['closed', 'no spec change: confirms #3']);
  });

  it('a question id of another project is unknown here', async () => {
    const { user, project } = await seed();
    const other = await createTestProject();
    const [q] = await createQuestionsCore(author(user.id), project.id, [{ body: { ja: 'q' } }]);
    await expect(answerQuestionCore(other.id, q!.id, { answer: { ja: 'x' } })).rejects.toBeInstanceOf(QuestionError);
  });

  it('open questions of a screen read as one line each, for get_screen_spec', async () => {
    const { user, project, screen, node } = await seed();
    const [q1] = await createQuestionsCore(author(user.id), project.id, [
      { body: { ja: '上限は\n税込？' }, nodeId: node.id },
      { body: { ja: '画面全体' }, screenId: screen.id },
    ]);
    await setQuestionStatusCore(project.id, q1!.id, { status: 'closed', resolution: 'x' });
    expect(await openQuestionLines(screen.id, 'ja')).toEqual(['Q-2: 画面全体']);
    await setQuestionStatusCore(project.id, q1!.id, { status: 'open' });
    expect(await openQuestionLines(screen.id, 'ja')).toEqual(['Q-1 (#3 金額): 上限は 税込？', 'Q-2: 画面全体']);
  });

  it('a spec read also lists the questions answered but not applied yet, with the answer', async () => {
    const { user, project, screen, node } = await seed();
    const [q1, q2] = await createQuestionsCore(author(user.id), project.id, [
      { body: { ja: '上限は税込？', vi: 'Giới hạn gồm thuế?' }, nodeId: node.id },
      { body: { ja: '画面全体' }, screenId: screen.id },
      { body: { ja: 'まだ' }, screenId: screen.id },
    ]);
    await answerQuestionCore(project.id, q1!.id, { answer: { ja: '税込\nです', vi: 'Gồm thuế' } });
    await answerQuestionCore(project.id, q2!.id, { answer: { ja: '不要' } });
    await setQuestionStatusCore(project.id, q2!.id, { status: 'closed', resolution: 'no change' });
    expect(await screenQuestionLines(screen.id, 'ja')).toEqual({ open: ['Q-3: まだ'], answered: ['Q-1 (#3 金額): 上限は税込？ → 税込 です'] });
    expect((await screenQuestionLines(screen.id, 'vi')).answered).toEqual(['Q-1 (#3 Số tiền): Giới hạn gồm thuế? → Gồm thuế']);
  });

  it('parses Q codes leniently', () => {
    expect([parseQuestionCode('Q-12'), parseQuestionCode(' q12 '), parseQuestionCode('Q-'), parseQuestionCode('12')]).toEqual([12, 12, null, null]);
  });
});

describe('Q&A sheet round trip', () => {
  beforeEach(resetUnitTestDb);

  it('exports the sheet, reads back what the client filled in even after a column was inserted, and reports unknown codes', async () => {
    const { user, project, node } = await seed();
    await createQuestionsCore(author(user.id), project.id, [{ body: { ja: '税込？', vi: 'Gồm thuế?' }, nodeId: node.id }, { body: { ja: '二つ目' } }]);
    const built = await buildWorkbook(project.id, 'qa', new Date('2026-11-20T10:00:00'));
    expect(built).toMatchObject({ fileName: '経費精算_質問管理表_20261120.xlsx', rows: 2 });
    const returned = await clientFills(built!.buffer, {
      'Q-1': ['税込です。', 'ABC 佐藤', new Date(2026, 10, 24)],
      'Q-2': ['不要です。', 'ABC 佐藤', '2026/11/25'],
    });
    expect(parseAnswerWorkbook(returned).map((a) => [a.code, a.answer, a.answeredBy, a.answeredAt?.getDate()])).toEqual([
      ['Q-1', '税込です。', 'ABC 佐藤', 24],
      ['Q-2', '不要です。', 'ABC 佐藤', 25],
    ]);

    expect(await importAnswersCore(project.id, returned)).toEqual({ updated: ['Q-1', 'Q-2'], unchanged: [], unknown: [], reopened: [] });
    expect(await importAnswersCore(project.id, returned)).toEqual({ updated: [], unchanged: ['Q-1', 'Q-2'], unknown: [], reopened: [] });
    const list = await listQuestionsCore(project.id);
    expect(list.map((q) => [q.status, q.answer])).toEqual([
      ['answered', { ja: '税込です。' }],
      ['answered', { ja: '不要です。' }],
    ]);

    const other = await createTestProject();
    expect(await importAnswersCore(other.id, returned)).toEqual({ updated: [], unchanged: [], unknown: ['Q-1', 'Q-2'], reopened: [] });
  });

  it('a closed question whose answer the client changed comes back as answered; one re-sent unchanged stays closed', async () => {
    const { user, project } = await seed();
    const [q1, q2] = await createQuestionsCore(author(user.id), project.id, [{ body: { ja: '税込？' } }, { body: { ja: '二つ目' } }]);
    for (const q of [q1!, q2!]) {
      await answerQuestionCore(project.id, q.id, { answer: { ja: 'はい' }, answeredBy: '佐藤' });
      await setQuestionStatusCore(project.id, q.id, { status: 'closed', resolution: 'applied' });
    }
    const built = await buildWorkbook(project.id, 'qa');
    const returned = await clientFills(built!.buffer, { 'Q-1': ['いいえ、税抜です', '佐藤', '2026/11/26'], 'Q-2': ['はい', '佐藤', '2026/11/26'] });
    const r = await importAnswersCore(project.id, returned);
    expect(r).toMatchObject({ updated: ['Q-1'], reopened: ['Q-1'] });
    const list = await listQuestionsCore(project.id);
    expect(list.map((q) => [q.code, q.status, q.answer.ja, q.resolution])).toEqual([
      ['Q-1', 'answered', 'いいえ、税抜です', 'applied'],
      ['Q-2', 'closed', 'はい', 'applied'],
    ]);
  });

  it('an imported question shows its key on the sheet, as on the Q&A page, and its answer comes back to it', async () => {
    const { user, project } = await seed();
    await createQuestionsCore(author(user.id), project.id, [{ body: { ja: '手作り' } }]); // Q-1
    await prisma.question.createMany({
      data: [
        { projectId: project.id, number: 5, externalKey: 'EXP_001/Q1', body: { ja: '取込1' } },
        { projectId: project.id, number: 6, externalKey: 'EXP_002/Q1', body: { ja: '取込2' } },
      ],
    });
    const built = await buildWorkbook(project.id, 'qa');
    const page = (await listQuestionsCore(project.id)).map((q) => q.code);
    expect(page).toEqual(['Q-1', 'EXP_001/Q1', 'EXP_002/Q1']);
    const returned = await clientFills(built!.buffer, {
      'Q-1': ['a1', '佐藤', '2026/11/26'],
      'EXP_001/Q1': ['k1', '佐藤', '2026/11/26'],
    });
    expect(parseAnswerWorkbook(returned).map((a) => a.code)).toEqual(['Q-1', 'EXP_001/Q1']);
    expect(await importAnswersCore(project.id, returned)).toEqual({ updated: ['Q-1', 'EXP_001/Q1'], unchanged: [], unknown: [], reopened: [] });
    const answers = Object.fromEntries((await listQuestionsCore(project.id)).map((q) => [q.code, q.answer.ja ?? null]));
    expect(answers).toEqual({ 'Q-1': 'a1', 'EXP_001/Q1': 'k1', 'EXP_002/Q1': null });
  });

  it('the sheet to send holds only the questions still open', async () => {
    const { user, project } = await seed();
    const [a] = await createQuestionsCore(author(user.id), project.id, [{ body: { ja: 'a' } }, { body: { ja: 'b' } }, { body: { ja: 'c' } }]);
    await answerQuestionCore(project.id, a!.id, { answer: { ja: 'ok' } });
    expect((await buildWorkbook(project.id, 'qa'))!.rows).toBe(3);
    expect((await buildWorkbook(project.id, 'qa', new Date(), { openOnly: true }))!.rows).toBe(2);
  });

  it('the sheet for the client can leave out the team\'s language, and refuses one the project lacks', async () => {
    const { user, project } = await seed();
    await createQuestionsCore(author(user.id), project.id, [{ body: { ja: '税込？', vi: 'Gồm thuế?' } }]);
    const headers = async (languages?: string[]) => {
      const built = await buildWorkbook(project.id, 'qa', new Date(), { languages });
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(built!.buffer as unknown as ArrayBuffer);
      return (wb.getWorksheet(QA_SHEET)!.getRow(5).values as unknown[]).filter((v) => typeof v === 'string' && v.startsWith('qa:q:'));
    };
    expect(await headers()).toEqual(['qa:q:ja', 'qa:q:vi']);
    expect(await headers(['ja'])).toEqual(['qa:q:ja']);
    expect(await headers(['vi'])).toEqual(['qa:q:vi']);
    await expect(buildWorkbook(project.id, 'qa', new Date(), { languages: ['jp'] })).rejects.toBeInstanceOf(WorkbookOptionError);
  });

  it('refuses a file that is not a Q&A sheet', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Sheet1').getCell('A1').value = 'hello';
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    expect(() => parseAnswerWorkbook(buffer)).toThrow(/No Q&A sheet found/);
    expect(() => parseAnswerWorkbook(Buffer.from('not excel'))).toThrow(QuestionError);
  });
});
