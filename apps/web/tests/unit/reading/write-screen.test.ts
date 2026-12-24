// write_reading_screen's core (design 2026-12-22-spec-rewrite §5.6, plan part 2–3 Task 6): one
// screen's fields, sections, items, parts and dropped pieces in one transaction, each linked to the
// source pieces it was written from.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { importScreenBundle } = await import('@/lib/spec-import/apply-screen');
const { readingStatus } = await import('@/lib/reading/status');
const { writeReadingScreenCore } = await import('@/lib/reading/write-screen');
const { runReadingChecks } = await import('@/lib/reading/checks');
const { screenFingerprint } = await import('@/lib/agent-spec/build-input');
const { importProjectBundle } = await import('@/lib/spec-import/apply-project');
const { makeBundle, makeProjectBundle } = await import('../spec-import/helpers');
const { actorFor, createTestProject, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

type Bundle = import('../spec-import/helpers').Bundle;
type Input = import('@/lib/reading/write-schema').ReadingScreenInput;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-write-'));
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

const C1 = 'aaaaaaa1111';
const C2 = 'bbbbbbb2222';
const FOLDER = '/work/spec-folder';

/** The kind the CLI gives each piece key (the helper derives it from the key prefix only). */
function kindOf(key: string): string {
  if (key.startsWith('meta')) return 'meta';
  if (/^(BR|UI)-\d+$/.test(key)) return 'rule';
  if (/^AC-/.test(key)) return 'ac';
  if (/^Q\d+#state$/.test(key)) return 'question-state';
  if (/^Q\d+$/.test(key)) return 'question';
  return key.split(':')[0];
}

/** The screen as the CLI sends it: B1 from its item, data and display rows; the messages table as two rows; a cross-check table nothing shows. */
async function base(): Promise<Bundle> {
  const b = await makeBundle({
    items: [
      { key: 'A1', section: 'A', name: { vi: 'Tìm', ja: '検索' }, type: 'Button', designKey: 'list', bbox: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }, spec: { logic: 'Search' } },
      { key: 'B1', section: 'B', name: { vi: 'Từ khoá', ja: 'キーワード' }, type: 'Textbox', designKey: 'list', bbox: { x: 0.4, y: 0.1, w: 0.2, h: 0.2 }, spec: { logic: 'Keyword', max: 100 } },
    ],
    acs: [
      { key: 'AC-1', section: 'A', given: 'g1', when: 'w1', then: 't1', targets: ['A1'] },
      { key: 'AC-2', section: 'B', given: 'g2', when: 'w2', then: 't2', targets: ['B1'] },
    ],
    questions: [
      { key: 'sc1/Q1', body: 'Which one?', priority: 'high', status: 'open', itemKey: 'B1' },
      { key: 'sc1/Q3', body: 'Max length?', priority: 'normal', status: 'open' },
    ],
  });
  b.items[1].pieces = ['item:B1', 'data:B1', 'display:B1'];
  b.rules[2].pieces = ['msg:1', 'msg:2'];
  return b;
}

/** The bundle as the CLI sends it at `commit`: real piece kinds, some texts replaced, the extra pieces, some pieces left out. */
function atCommit(b: Bundle, commit: string, opts: { texts?: Record<string, string>; extra?: string[]; without?: string[] } = {}): Bundle {
  const { texts = {}, extra = ['data:B1', 'display:B1', 'msg:2', 'crosscheck'], without = [] } = opts;
  const p = b.source.path;
  const have = new Set(b.pieces.map((x) => x.key));
  const pieces = [
    ...b.pieces.map((x) => ({ ...x, kind: kindOf(x.key), text: texts[x.key] ?? x.text })),
    ...extra.filter((k) => !have.has(k)).map((key, i) => ({ key, kind: kindOf(key), path: p, lineStart: 100 + i, lineEnd: 100 + i, text: texts[key] ?? `source of ${key}` })),
  ].filter((x) => !without.includes(x.key));
  return { ...b, sync: { ...b.sync, commit, folderPath: FOLDER }, pieces };
}

/** Imports the bundle and finishes its run, as `canonspec import` does. */
async function run(bundle: Bundle) {
  const r = await importScreenBundle(actorFor(user), projectId, bundle, { force: false });
  await prisma.sourceSync.updateMany({ where: { projectId, finishedAt: null }, data: { finishedAt: new Date() } });
  return r;
}
const write = (input: Omit<Input, 'projectId' | 'screen'>) => writeReadingScreenCore(actorFor(user), { projectId, screen: 'sc1', ...input });
async function written(input: Omit<Input, 'projectId' | 'screen'>) {
  const r = await write(input);
  if (!r.success) throw new Error(r.error);
  return r.data;
}
const status = () => prisma.$transaction((tx) => readingStatus(tx, { projectId, scope: 'sc1' }));
const pieceOf = (key: string) => prisma.sourcePiece.findFirstOrThrow({ where: { projectId, scope: 'sc1', key } });
const node = (key: string) => prisma.node.findFirst({ where: { screen: { projectId, screenId: 'sc1' }, externalKey: key }, include: { spec: true } });
/** The element's links as `[piece key, mode, at the current hash]`, sorted. */
async function linksOf(where: { nodeId?: string; sectionId?: string; screenDbId?: string; acId?: string; questionId?: string }) {
  const rows = await prisma.sourceLink.findMany({ where, include: { piece: true } });
  return rows
    .map((l) => [l.piece?.key ?? `added: ${l.note}`, l.mode, l.piece ? l.hashAtWrite === l.piece.hash : null] as const)
    .sort((a, b) => a[0].localeCompare(b[0]));
}
const ERRORS = { key: 'ERRORS', name: 'Lỗi', logic: '- Không tìm thấy: hiện thông báo.', sources: ['msg:1', 'msg:2'] };

describe('writeReadingScreenCore', () => {
  it('writing item B1 takes over the imported row: same id, Vietnamese name and logic and facts, Japanese name and box kept, two rewritten links and the display row still verbatim', async () => {
    await run(atCommit(await base(), C1));
    const before = (await node('B1'))!;
    const out = await written({
      items: [{ key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox', logic: 'Nhập từ khoá để tìm sách.', facts: '- Tối đa: 100 ký tự', sources: ['item:B1', 'data:B1'] }],
    });
    expect(out.written).toEqual([{ kind: 'item', key: 'B1', action: 'updated' }]);
    const after = (await node('B1'))!;
    expect(after.id).toBe(before.id);
    expect(after.itemName).toEqual({ vi: 'Ô từ khoá', ja: 'キーワード' });
    expect(after.spec!.logic).toMatchObject({ vi: 'Nhập từ khoá để tìm sách.' });
    expect(after.spec!.facts).toEqual({ vi: '- Tối đa: 100 ký tự' });
    expect(after.spec!.max).toBe('100');
    expect([after.designId, after.bbox, after.anchorStatus, after.sectionId]).toEqual([before.designId, before.bbox, before.anchorStatus, before.sectionId]);
    // The display row the call does not name stays linked verbatim: shown, not rewritten yet.
    expect(await linksOf({ nodeId: after.id })).toEqual([
      ['data:B1', 'rewritten', true],
      ['display:B1', 'verbatim', true],
      ['item:B1', 'rewritten', true],
    ]);
    const s = await status();
    expect(s.notShown).toEqual(['crosscheck']);
    expect(s.notRewritten).toEqual(expect.arrayContaining(['display:B1', 'item:A1']));
    expect(out.notShown).toEqual(s.notShown);
    // Nothing this call deleted is waiting for an import.
    expect(out.reimport).toBeNull();
    expect(out.check).toMatchObject({ errors: [], counts: { cards: 2, parts: 3, notShown: 1 } });
    // The pieces left to cover, one coverage warning each; nothing else on B1.
    expect(out.check.warnings.filter((f) => f.check !== 'coverage')).toEqual([]);
    expect(out.check.warnings.map((f) => f.key)).toEqual(expect.arrayContaining(['crosscheck', 'display:B1', 'item:A1']));
    expect(out.check.warnings).toHaveLength(s.notShown.length + s.notRewritten.length);
    // A SpecRevision for the write, as the import writes one.
    expect(await prisma.specRevision.count({ where: { nodeId: after.id } })).toBeGreaterThan(1);
  });

  it('part ERRORS from every message row deletes the verbatim MESSAGES rule; a part with `added` has one added link', async () => {
    await run(atCommit(await base(), C1));
    const out = await written({ parts: [ERRORS, { key: 'COMMON', name: 'Rule chung', logic: 'Áp dụng cho mọi ô.', added: 'gom các rule chung' }] });
    expect(out.written).toEqual([
      { kind: 'part', key: 'ERRORS', action: 'created' },
      { kind: 'part', key: 'COMMON', action: 'created' },
    ]);
    expect(out.deleted).toEqual([{ kind: 'part', key: 'MESSAGES', why: 'covered' }]);
    expect(await node('MESSAGES')).toBeNull();
    const errors = (await node('ERRORS'))!;
    expect(errors).toMatchObject({ specScope: 'screen', status: 'review', itemName: { vi: 'Lỗi' } });
    expect(await linksOf({ nodeId: errors.id })).toEqual([
      ['msg:1', 'rewritten', true],
      ['msg:2', 'rewritten', true],
    ]);
    expect(await linksOf({ nodeId: (await node('COMMON'))!.id })).toEqual([['added: gom các rule chung', 'added', null]]);
  });

  it('writes sections and the screen fields, linked to their pieces; the version piece stays verbatim', async () => {
    const r = await run(atCommit(await base(), C1));
    const sectionBefore = await prisma.section.findFirstOrThrow({ where: { screenId: r.screenDbId, code: 'A' } });
    const out = await written({
      fields: { name: 'Tìm sách', description: 'Màn tìm sách theo từ khoá.', sources: ['meta'] },
      sections: [{ code: 'A', name: 'Đầu trang', sources: ['area:A'] }, { code: 'C', name: 'Kết quả', added: 'nhóm kết quả cho dễ đọc' }],
      items: [{ key: 'C9', name: { vi: 'Danh sách' }, type: 'Text', section: 'C', logic: 'Hiện kết quả.', noBox: 'không có trên thiết kế', added: 'ô kết quả thiếu trong spec' }],
    });
    expect(out.written).toEqual([
      { kind: 'screen', key: 'sc1', action: 'updated' },
      { kind: 'section', key: 'A', action: 'updated' },
      { kind: 'section', key: 'C', action: 'created' },
      { kind: 'item', key: 'C9', action: 'created' },
    ]);
    const screen = await prisma.screen.findUniqueOrThrow({ where: { id: r.screenDbId } });
    expect(screen).toMatchObject({ name: 'Tìm sách', description: 'Màn tìm sách theo từ khoá.', version: '0.2.0' });
    expect(await linksOf({ screenDbId: r.screenDbId })).toEqual([
      ['meta', 'rewritten', true],
      ['meta:version', 'verbatim', true],
    ]);
    const section = await prisma.section.findUniqueOrThrow({ where: { id: sectionBefore.id } });
    expect(section.name).toEqual({ vi: 'Đầu trang' });
    expect(await linksOf({ sectionId: section.id })).toEqual([['area:A', 'rewritten', true]]);
    const c9 = (await node('C9'))!;
    const c = await prisma.section.findFirstOrThrow({ where: { screenId: r.screenDbId, code: 'C' } });
    expect(c9).toMatchObject({ sectionId: c.id, noBoxReason: 'không có trên thiết kế', status: 'review', specScope: 'node', bbox: null });
  });

  describe('refusals', () => {
    const refused = async (input: Omit<Input, 'projectId' | 'screen'>) => {
      const r = await write(input);
      expect(r.success).toBe(false);
      return r.success ? '' : r.error;
    };
    const b1 = (src: { sources?: string[]; added?: string }) => ({ items: [{ key: 'B1', name: { vi: 'Ô' }, type: 'Textbox' as const, logic: 'x', ...src }] });

    it('an unknown key, a removed piece, an always-verbatim piece, both or neither of sources and added', async () => {
      await run(atCommit(await base(), C1, { extra: ['data:B1', 'display:B1', 'msg:2', 'crosscheck', 'text:old'] }));
      await run(atCommit(await base(), C2));
      expect(await refused(b1({ sources: ['item:B1', 'item:NOPE'] }))).toBe('items[0]: unknown source piece "item:NOPE"');
      expect(await refused(b1({ sources: ['text:old'] }))).toBe('items[0]: source piece "text:old" was removed in sync bbbbbbb');
      expect(await refused({ parts: [{ ...ERRORS, sources: ['Q1#state'] }] })).toBe('parts[0]: "Q1#state" always follows the file; do not name it');
      expect(await refused({ fields: { name: 'x', sources: ['meta:version'] } })).toBe('fields: "meta:version" always follows the file; do not name it');
      expect(await refused(b1({ sources: ['item:B1'], added: 'một lý do' }))).toBe('items[0]: give either sources or added, not both');
      expect(await refused(b1({}))).toBe('items[0]: give sources (the piece keys it was written from) or added (why it is not in the source)');
    });

    it('bad keys and duplicates name their entry', async () => {
      await run(atCommit(await base(), C1));
      expect(await refused({ items: [{ key: 'b1', name: { vi: 'Ô' }, type: 'Textbox', logic: 'x', sources: ['item:B1'] }] })).toMatch(/^items\[0\]\.key: /);
      expect(await refused({ parts: [ERRORS, ERRORS] })).toBe('parts[1]: key "ERRORS" is already used by parts[0] in this call');
      expect(await refused({ parts: [{ ...ERRORS, key: 'B1' }] })).toBe('parts[0]: "B1" looks like an item key; write it under items');
      // An item key held by a part row (data from before the key formats): refused, not turned into an item.
      await prisma.node.updateMany({ where: { externalKey: 'MESSAGES' }, data: { externalKey: 'Z9' } });
      expect(await refused({ items: [{ ...b1({ sources: ['item:B1'] }).items[0], key: 'Z9' }] })).toBe('items[0]: "Z9" is a part of this screen, not an item');
      expect(await refused({ ...b1({ sources: ['item:B1'] }), dropped: [{ piece: 'item:B1', reason: 'không cần' }] })).toBe(
        'dropped[0]: "item:B1" is also a source of items[0]: a piece is either written or dropped',
      );
      expect(await refused({ items: [{ ...b1({ sources: ['item:B1'] }).items[0], section: 'Z' }] })).toBe('items[0]: no section "Z" on this screen or in this call');
      expect(await refused({})).toBe('nothing to write: give fields, sections, items, parts, acs, questions or dropped (or replace: true)');
      await importProjectBundle(actorFor(user), projectId, makeProjectBundle({ sharedSpecs: [{ key: '_common/loan', name: 'Loan', logic: 'x' }] }), { force: false });
      expect(await refused({ dropped: [{ piece: '_common/loan#top', reason: 'không cần' }] })).toBe(
        'dropped[0]: "_common/loan#top" is a project piece; drop it with write_reading_project',
      );
    });

    it('no finished import, an unknown screen', async () => {
      await importScreenBundle(actorFor(user), projectId, atCommit(await base(), C1), { force: false });
      expect(await refused({ parts: [ERRORS] })).toBe('Import the spec folder first (canonspec import <folder>): there is no source to link to.');
      const other = await writeReadingScreenCore(actorFor(user), { projectId, screen: 'nope', parts: [ERRORS] });
      expect(other).toEqual({ success: false, error: 'unknown screen "nope" in this project: use a screenCode from list_screens' });
    });

    it('a bad entry rolls back the whole screen', async () => {
      const r = await run(atCommit(await base(), C1));
      const snapshot = async () => ({
        nodes: await prisma.node.findMany({ where: { screenId: r.screenDbId }, include: { spec: true }, orderBy: { id: 'asc' } }),
        sections: await prisma.section.findMany({ where: { screenId: r.screenDbId }, orderBy: { id: 'asc' } }),
        links: await prisma.sourceLink.findMany({ where: { projectId }, orderBy: { id: 'asc' } }),
        versions: await prisma.screenVersion.count({ where: { screenId: r.screenDbId } }),
      });
      const before = await snapshot();
      const parts = Array.from({ length: 40 }, (_, i) => ({ key: `PART_${i + 1}`, name: `Phần ${i + 1}`, logic: 'x', added: 'thêm cho đủ' }));
      parts[39] = { ...parts[39], added: undefined, sources: ['msg:1', 'msg:9'] } as never;
      const error = await refused({
        sections: [{ code: 'A', name: 'Đầu trang', sources: ['area:A'] }],
        items: [{ key: 'B1', name: { vi: 'Ô' }, type: 'Textbox', logic: 'x', sources: ['item:B1'] }],
        parts,
      });
      expect(error).toBe('parts[39]: unknown source piece "msg:9"');
      expect(await snapshot()).toEqual(before);
    });
  });

  it('one rewrite version per call; a stale expectedFingerprint is refused', async () => {
    const r = await run(atCommit(await base(), C1));
    const versions = () => prisma.screenVersion.findMany({ where: { screenId: r.screenDbId }, orderBy: { number: 'asc' } });
    const count = (await versions()).length;
    const fingerprint = (await screenFingerprint(r.screenDbId))!;
    const stale = await write({ expectedFingerprint: '0123456789abcdef', parts: [ERRORS] });
    expect(stale).toEqual({ success: false, error: 'stale_fingerprint' });
    const out = await written({ expectedFingerprint: fingerprint, reason: 'viết lại màn tìm sách', parts: [ERRORS] });
    expect(out.newFingerprint).not.toBe(fingerprint);
    expect(out.newFingerprint).toBe(await screenFingerprint(r.screenDbId));
    const after = await versions();
    expect(after).toHaveLength(count + 1);
    expect(after.at(-1)).toMatchObject({ source: 'rewrite', reason: 'viết lại màn tìm sách' });
  });

  it('replace: true without B1 deletes it; its pieces are not shown until the next import, which recreates B1 verbatim', async () => {
    const bundle = atCommit(await base(), C1);
    await run(bundle);
    const b1 = { key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox' as const, logic: 'Nhập từ khoá.', sources: ['item:B1', 'data:B1', 'display:B1'] };
    await written({ items: [b1], parts: [ERRORS] });
    const out = await written({ replace: true, parts: [ERRORS] });
    expect(out.deleted).toEqual([{ kind: 'item', key: 'B1', why: 'replace' }]);
    expect(await node('B1')).toBeNull();
    expect(out.notShown).toEqual(['item:B1', 'data:B1', 'display:B1', 'crosscheck']);
    expect(out.reimport).toBe(`canonspec import ${FOLDER} --ref aaaaaaa`);

    const again = await run({ ...bundle, sync: { ...bundle.sync, runId: randomUUID() } });
    expect(again.counts.items).toMatchObject({ created: 1, unchanged: 1 });
    expect(again.newlyRewritten).toEqual([]);
    const recreated = (await node('B1'))!;
    expect(recreated.itemName).toEqual({ vi: 'Từ khoá', ja: 'キーワード' });
    expect(await linksOf({ nodeId: recreated.id })).toEqual([
      ['data:B1', 'verbatim', true],
      ['display:B1', 'verbatim', true],
      ['item:B1', 'verbatim', true],
    ]);
    // The rows that pointed at B1 follow the file again: AC-2 targets it, Q1 is about it.
    const ac2 = await prisma.acceptanceCriterion.findFirstOrThrow({ where: { externalKey: 'AC-2' }, include: { targets: true } });
    expect(ac2.targets.map((t) => t.nodeId)).toEqual([recreated.id]);
    expect(await linksOf({ acId: ac2.id })).toEqual([['AC-2', 'verbatim', true]]);
    const q1 = await prisma.question.findFirstOrThrow({ where: { externalKey: 'sc1/Q1' } });
    expect(q1.nodeId).toBe(recreated.id);
    expect((await status()).notShown).toEqual(['crosscheck']);
  });

  it('replace: true without a section that still holds verbatim items: the next import brings the section and its items back unedited', async () => {
    const bundle = atCommit(await base(), C1);
    const r = await run(bundle);
    await written({ sections: [{ code: 'A', name: 'Đầu trang', sources: ['area:A'] }] });
    const out = await written({ replace: true, parts: [ERRORS] });
    expect(out.deleted).toEqual([
      { kind: 'section', key: 'A', why: 'replace' },
      { kind: 'part', key: 'MESSAGES', why: 'covered' },
    ]);
    expect((await node('A1'))!.sectionId).toBeNull();
    const again = await run({ ...bundle, sync: { ...bundle.sync, runId: randomUUID() } });
    expect(again.newlyRewritten).toEqual([]);
    const a = await prisma.section.findFirstOrThrow({ where: { screenId: r.screenDbId, code: 'A' } });
    expect((await node('A1'))!.sectionId).toBe(a.id);
    expect((await prisma.acceptanceCriterion.findFirstOrThrow({ where: { externalKey: 'AC-1' } })).sectionId).toBe(a.id);
  });

  it('replace: true without fields gives the screen fields back to the file at the next import', async () => {
    const bundle = atCommit(await base(), C1);
    const r = await run(bundle);
    await written({ fields: { name: 'Tìm sách', sources: ['meta'] } });
    const out = await written({ replace: true, parts: [ERRORS] });
    expect(out.deleted).toEqual([
      { kind: 'screen', key: 'sc1', why: 'replace' },
      { kind: 'part', key: 'MESSAGES', why: 'covered' },
    ]);
    expect(await linksOf({ screenDbId: r.screenDbId })).toEqual([
      ['meta', 'verbatim', true],
      ['meta:version', 'verbatim', true],
    ]);
    await run({ ...bundle, sync: { ...bundle.sync, runId: randomUUID() } });
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: r.screenDbId } })).name).toBe('Search');
  });

  it('re-import after a rewrite writes nothing', async () => {
    const bundle = atCommit(await base(), C1);
    const r = await run(bundle);
    await written({
      sections: [{ code: 'A', name: 'Đầu trang', sources: ['area:A'] }],
      items: [{ key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox', logic: 'Nhập từ khoá.', facts: '- Tối đa 100', sources: ['item:B1', 'data:B1', 'display:B1'] }],
      parts: [ERRORS],
    });
    const b1Before = (await node('B1'))!;
    const versions = await prisma.screenVersion.count({ where: { screenId: r.screenDbId } });

    const again = await run(bundle);
    const zero = { created: 0, updated: 0, deleted: 0 };
    expect(again.counts).toMatchObject({
      sections: { ...zero, unchanged: 2 },
      items: { ...zero, unchanged: 2 },
      rules: { ...zero, deleted: 1, unchanged: 2 },
      acs: { ...zero, unchanged: 2 },
      questions: { ...zero, unchanged: 2 },
    });
    expect(again.stale).toEqual([]);
    expect(again.newlyRewritten).toEqual([]);
    expect(await node('MESSAGES')).toBeNull();
    expect(await prisma.screenVersion.count({ where: { screenId: r.screenDbId } })).toBe(versions);
    const b1After = (await node('B1'))!;
    expect([b1After.itemName, b1After.spec, b1After.bbox, b1After.contentVersion]).toEqual([b1Before.itemName, b1Before.spec, b1Before.bbox, b1Before.contentVersion]);
  });

  it('a dropped piece is covered; it is listed stale once the piece changes; replace: true without it removes the link', async () => {
    await run(atCommit(await base(), C1));
    const out = await written({ dropped: [{ piece: 'crosscheck', reason: 'bảng đối chiếu nội bộ' }] });
    expect(out.written).toEqual([]);
    expect(out.notShown).toEqual([]);
    expect(out.reimport).toBeNull();
    expect((await status()).dropped).toEqual([{ key: 'crosscheck', reason: 'bảng đối chiếu nội bộ', stale: false }]);
    const crosscheck = await pieceOf('crosscheck');
    expect(await prisma.sourceLink.findFirstOrThrow({ where: { pieceId: crosscheck.id } })).toMatchObject({
      mode: 'dropped',
      nodeId: null,
      hashAtWrite: crosscheck.hash,
      note: 'bảng đối chiếu nội bộ',
    });
    // Written again with another reason: still one link.
    await written({ dropped: [{ piece: 'crosscheck', reason: 'chỉ để đối chiếu' }] });
    expect(await prisma.sourceLink.count({ where: { pieceId: crosscheck.id } })).toBe(1);

    const imported = await run(atCommit(await base(), C2, { texts: { crosscheck: 'a changed table' } }));
    expect((await status()).dropped).toEqual([{ key: 'crosscheck', reason: 'chỉ để đối chiếu', stale: true }]);
    // The import report and the counts say so too.
    expect(imported.staleDropped).toEqual(['crosscheck']);
    const check = await prisma.$transaction(async (tx) => runReadingChecks(tx, { projectId, screenDbId: (await node('B1'))!.screenId }));
    expect(check.counts.staleDropped).toBe(1);

    const replaced = await written({ replace: true, sections: [{ code: 'A', name: 'Đầu trang', sources: ['area:A'] }] });
    expect(replaced.deleted).toEqual([{ kind: 'dropped', key: 'crosscheck', why: 'replace' }]);
    expect((await status()).dropped).toEqual([]);
    expect(replaced.notShown).toEqual(['crosscheck']);
    // No element was deleted: an import would bring nothing back.
    expect(replaced.reimport).toBeNull();
  });

  it('a piece dropped by one call and named as a source by a later one is dropped no longer', async () => {
    await run(atCommit(await base(), C1));
    await written({ dropped: [{ piece: 'crosscheck', reason: 'bảng đối chiếu nội bộ' }] });
    await written({ parts: [{ key: 'COMMON', name: 'Rule chung', logic: 'Đối chiếu kết quả với bảng.', sources: ['crosscheck'] }] });
    const crosscheck = await pieceOf('crosscheck');
    expect((await prisma.sourceLink.findMany({ where: { pieceId: crosscheck.id } })).map((l) => l.mode)).toEqual(['rewritten']);
    expect((await status()).dropped).toEqual([]);
  });

  it('the pieces a card does not name stay verbatim through the next import, and a change to them is no stale', async () => {
    await run(atCommit(await base(), C1));
    const b1 = { key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox' as const, logic: 'Nhập từ khoá.', sources: ['item:B1', 'data:B1'] };
    await written({ items: [b1] });
    const again = await run(atCommit(await base(), C2, { texts: { 'display:B1': 'a changed display row' }, extra: ['data:B1', 'display:B1', 'msg:2', 'crosscheck', 'text:new'] }));
    expect(again.newlyRewritten).toEqual([]);
    // The import report: a new piece is not shown, the pieces still verbatim are not rewritten yet; both are uncovered.
    const s0 = await status();
    expect(again.notRewritten).toEqual(s0.notRewritten);
    expect(again.notRewritten).toContain('display:B1');
    expect(again.uncovered).toEqual([...s0.notShown, ...s0.notRewritten]);
    expect(s0.notShown).toContain('text:new');
    expect(again.staleDropped).toEqual([]);
    const id = (await node('B1'))!.id;
    const display = await pieceOf('display:B1');
    const link = await prisma.sourceLink.findFirstOrThrow({ where: { nodeId: id, pieceId: display.id } });
    expect(link.mode).toBe('verbatim');
    const s = await status();
    expect(s.stale).toEqual([]);
    expect(s.notRewritten).toContain('display:B1');
    // Written again: the verbatim link is refreshed to the piece's current hash.
    await written({ items: [b1] });
    expect((await prisma.sourceLink.findUniqueOrThrow({ where: { id: link.id } })).hashAtWrite).toBe(display.hash);
  });

  it('refreshedStale: an item stale since the last import, carried forward unchanged under replace: true, is listed and current again', async () => {
    await run(atCommit(await base(), C1));
    const B1 = { key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox' as const, logic: 'Nhập từ khoá để tìm sách.', sources: ['item:B1', 'data:B1'] };
    expect((await written({ items: [B1] })).refreshedStale).toEqual([]);
    await run(atCommit(await base(), C2, { texts: { 'data:B1': 'Tối đa 50 ký tự' } }));
    expect((await status()).stale.map((x) => x.key)).toEqual(['B1']);

    const again = await written({ replace: true, items: [B1] });
    expect(again.refreshedStale).toEqual([{ kind: 'item', key: 'B1', pieces: ['data:B1'] }]);
    expect((await status()).stale).toEqual([]);
    // Written again with nothing stale: nothing to list.
    expect((await written({ replace: true, items: [B1] })).refreshedStale).toEqual([]);
  });

  it('writes 300 dropped pieces in one call', async () => {
    const many = Array.from({ length: 300 }, (_, i) => `legend:${i + 1}`);
    await run(atCommit(await base(), C1, { extra: ['data:B1', 'display:B1', 'msg:2', 'crosscheck', ...many] }));
    const out = await written({ dropped: many.map((piece) => ({ piece, reason: 'chú thích bảng' })) });
    expect(out.notShown).toEqual(['crosscheck']);
    expect((await status()).dropped).toHaveLength(300);
    // Again with one reason changed: still one link per piece.
    await written({ dropped: many.map((piece, i) => ({ piece, reason: i === 0 ? 'chú thích khác' : 'chú thích bảng' })) });
    expect(await prisma.sourceLink.count({ where: { projectId, mode: 'dropped' } })).toBe(300);
    expect((await status()).dropped[0]).toMatchObject({ key: 'legend:1', reason: 'chú thích khác' });
  });
});
