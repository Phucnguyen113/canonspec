// The whole rewrite cycle on the unit fixture (design 2026-12-22-spec-rewrite §5.3–§5.6): a full
// rewrite, an import of a changed file, an ack, a revert of a Qn and an item, the import again, and a
// second full rewrite carrying the rest forward. No import ever writes over the reading layer, and
// every change of the file shows up as stale, uncovered or acknowledged.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { readingStatus } = await import('@/lib/reading/status');
const { writeReadingScreenCore } = await import('@/lib/reading/write-screen');
const { ackSourceChange } = await import('@/lib/reading/ack');
const { revertToVerbatim } = await import('@/lib/reading/revert');
const { actorFor, createTestProject, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { atCommit, base, C1, C2, run: runAs } = await import('./screen-fixture');

type Input = import('@/lib/reading/write-schema').ReadingScreenInput;
type Bundle = import('../spec-import/helpers').Bundle;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-cycle-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

let user: Awaited<ReturnType<typeof createTestUser>>;
let projectId: string;
beforeEach(async () => {
  await resetUnitTestDb();
  user = await createTestUser();
  projectId = (await createTestProject()).id;
});

const run = (bundle: Bundle) => runAs(user, projectId, bundle);
async function written(input: Omit<Input, 'projectId' | 'screen'>) {
  const r = await writeReadingScreenCore(actorFor(user), { projectId, screen: 'sc1', ...input });
  if (!r.success) throw new Error(r.error);
  return r.data;
}
const status = () => prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: 'sc1' }));
const node = (key: string) => prisma.node.findFirst({ where: { screen: { projectId, screenId: 'sc1' }, externalKey: key }, include: { spec: true } });
const question = (key: string) => prisma.question.findFirstOrThrow({ where: { projectId, externalKey: `sc1/${key}` } });
const logicOf = async (key: string) => ((await node(key))!.spec!.logic as Record<string, string>).vi;

// The reading layer of sc1, element by element (`write-input.md`).
const FIELDS = { name: 'Tìm sách', description: 'Thủ thư tìm sách theo từ khoá.', sources: ['meta'] };
const SECTIONS = [
  { code: 'A', name: 'Thanh trên', sources: ['area:A'] },
  { code: 'B', name: 'Bộ lọc', sources: ['area:B'] },
];
const A1 = { key: 'A1', name: { vi: 'Nút tìm' }, type: 'Button' as const, logic: 'Bấm để chạy tìm kiếm với từ khoá đã nhập.', sources: ['item:A1'] };
const B1 = { key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox' as const, logic: 'Nhập từ khoá muốn tìm, tối đa 100 ký tự.', sources: ['item:B1', 'data:B1', 'display:B1'] };
const B1_V2 = { ...B1, logic: 'Nhập từ khoá muốn tìm, tối đa 50 ký tự.' };
const PARTS = [
  { key: 'BR-1', name: 'Lọc AND', logic: 'Sách phải khớp cả tên và tác giả.', sources: ['BR-1'] },
  { key: 'UI-6', name: 'Nút mở', logic: 'Mở trang chi tiết của sách được chọn.', sources: ['UI-6'] },
  { key: 'ERRORS', name: 'Lỗi', logic: '- Không có sách khớp: hiện thông báo trống.', sources: ['msg:1'] },
];
const ac = (key: string, target: string, then: string) => ({ key, title: `Kiểm tra ${key}`, given: 'Thủ thư đang ở trang tìm sách.', when: `Thủ thư dùng ${target}.`, then, target, sources: [key] });
const ACS = [ac('AC-1', 'A1', '- Bảng kết quả hiện ra.'), ac('AC-2', 'B1', '- Chỉ còn sách khớp từ khoá.')];
const Q1 = { key: 'Q1', body: 'Ô từ khoá nhận những ký tự nào?', item: 'B1', sources: ['Q1'] };
const Q3 = { key: 'Q3', body: 'Độ dài tối đa của từ khoá là bao nhiêu?', sources: ['Q3'] };

/** The file at C2: B1's row, BR-1 (a typo), Q3's wording and A1's row change, and a new note. */
const v2 = async () =>
  atCommit(await base(), C2, {
    extra: ['data:B1', 'display:B1', 'text:note'],
    texts: { 'item:B1': 'B1 | Textbox | max 50', 'BR-1': 'BR-1 Both must match (typo fixed)', Q3: 'Q3 Max length of the keyword?', 'item:A1': 'A1 | Button | runs the search' },
  });

describe('the rewrite cycle', () => {
  it('rewrite → import v2 → ack → revert a Qn and an item → import again → rewrite again: no import writes over the reading layer, every change is seen', async () => {
    await run(atCommit(await base(), C1));

    // 1. The whole screen, every piece shown or dropped.
    const first = await written({ replace: true, fields: FIELDS, sections: SECTIONS, items: [A1, B1], parts: PARTS, acs: ACS, questions: [Q1, Q3] });
    expect(first.check.errors).toEqual([]);
    expect(first.check.warnings).toEqual([]);
    expect(first.refreshedStale).toEqual([]);
    expect(await status()).toMatchObject({ owned: true, stale: [], notShown: [], notRewritten: [], dropped: [] });

    // 2. The BrSE changes the file. The import leaves every rewritten row as it is.
    const imported = await run(await v2());
    expect(await logicOf('B1')).toBe(B1.logic);
    expect(await logicOf('A1')).toBe(A1.logic);
    expect(await logicOf('BR-1')).toBe(PARTS[0].logic);
    expect((await question('Q3')).body).toEqual({ vi: Q3.body });
    expect(imported.stale.map((s) => s.key).sort()).toEqual(['A1', 'B1', 'BR-1', 'sc1/Q3']);
    expect(imported.uncovered).toEqual(['text:note']);
    expect(imported.notRewritten).toEqual([]);

    // 3. The typo does not change BR-1's meaning: acknowledged.
    const acked = await prisma.$transaction((tx) =>
      ackSourceChange(tx, actorFor(user), { projectId, screen: 'sc1', elements: [{ kind: 'part', key: 'BR-1' }], note: 'only a typo fixed in the source', via: 'agent' }),
    );
    expect(acked.acknowledged).toEqual([{ kind: 'part', key: 'BR-1', piece: 'BR-1' }]);

    // 4. Q3 and A1 go back to the file.
    const reverted = await prisma.$transaction((tx) =>
      revertToVerbatim(tx, actorFor(user), {
        projectId,
        screen: 'sc1',
        elements: [
          { kind: 'question', key: 'Q3' },
          { kind: 'item', key: 'A1' },
        ],
      }),
    );
    expect(reverted.deleted).toEqual([
      { kind: 'question', key: 'Q3' },
      { kind: 'item', key: 'A1' },
    ]);

    // 5. The import again: A1 and Q3 follow the file; the rewritten rows still stand.
    const again = await run(await v2());
    expect(await logicOf('B1')).toBe(B1.logic);
    expect(await logicOf('BR-1')).toBe(PARTS[0].logic);
    expect((await node('A1'))!.spec!.logic).not.toEqual(expect.objectContaining({ vi: A1.logic }));
    expect((await question('Q3')).body).not.toEqual({ vi: Q3.body });
    // Every change of v2: B1 stale, BR-1 acknowledged, A1 and Q3 shown verbatim (not rewritten yet), the note not shown.
    const s = await status();
    expect(s.stale.map((x) => x.key)).toEqual(['B1']);
    expect(s.notShown).toEqual(['text:note']);
    expect([...s.notRewritten].sort()).toEqual(['Q3', 'item:A1']);
    expect(again.stale.map((x) => x.key)).toEqual(['B1']);
    expect(again.uncovered).toEqual(['text:note', ...s.notRewritten]);

    // 6. B1 is rewritten for the change first; it was stale, so the call says it made it current.
    expect((await written({ items: [B1_V2] })).refreshedStale).toEqual([{ kind: 'item', key: 'B1', pieces: ['item:B1'] }]);

    // 7. The whole screen again: A1 and Q3 rewritten anew, the rest carried forward, the note dropped. Nothing stale was carried.
    const second = await written({
      replace: true,
      fields: FIELDS,
      sections: SECTIONS,
      items: [{ ...A1, logic: 'Bấm để chạy tìm kiếm, kết quả hiện ở bảng.' }, B1_V2],
      parts: PARTS,
      acs: ACS,
      questions: [Q1, { ...Q3, body: 'Từ khoá dài tối đa bao nhiêu ký tự?' }],
      dropped: [{ piece: 'text:note', reason: 'ghi chú nội bộ của BrSE' }],
    });
    expect(second.refreshedStale).toEqual([]);
    expect(second.clearedWaits).toEqual([]);
    expect(second.deleted).toEqual([]);
    expect(second.check.errors).toEqual([]);
    expect(second.check.warnings).toEqual([]);
    expect(await status()).toMatchObject({ stale: [], notShown: [], notRewritten: [], dropped: [{ key: 'text:note', reason: 'ghi chú nội bộ của BrSE', stale: false }] });
  });
});
