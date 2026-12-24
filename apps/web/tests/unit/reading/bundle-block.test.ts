// The content half of `SpecBundle.reading` (plan part 4 Task 2): cards in display order with their
// ACs and questions, and spec issues with the crop and the quoted sides.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { buildReadingContent } = await import('@/lib/reading/bundle-block');
const { buildBundle } = await import('@/lib/build-bundle');
const { writeReadingScreenCore } = await import('@/lib/reading/write-screen');
const { base, atCommit, run, C1 } = await import('./screen-fixture');
const { actorFor, createTestDesign, createTestNode, createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

type Input = import('@/lib/reading/write-schema').ReadingScreenInput;

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'xfs-reading-bundle-'));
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

const REPO = 'https://github.com/acme/spec';
const TABLE = '| Từ khoá | Kết quả |\n|---|---|\n| abc | 0 |';
const CONTEXT = 'Thủ thư đã đăng nhập, hôm nay là 2026-01-05.';

/** Imports sc1 with only the BR-1 rule (UI-6 and MESSAGES would be two more cards). */
async function imported() {
  const b = await base();
  b.rules = b.rules.slice(0, 1);
  const bundle = atCommit(b, C1);
  bundle.sync = { ...bundle.sync, repoUrl: REPO };
  return (await run(user, projectId, bundle)).screenDbId;
}

async function write(input: Omit<Input, 'projectId' | 'screen'>) {
  const r = await writeReadingScreenCore(actorFor(user), { projectId, screen: 'sc1', ...input });
  if (!r.success) throw new Error(r.error);
  return r.data;
}

const added = 'viết thêm cho test';
const part = (key: string, logic = `Nội dung ${key}`) => ({ key, name: key, logic, added });
const ITEMS: Input['items'] = [
  { key: 'A1', name: { vi: 'Nút tìm' }, type: 'Button', logic: 'Bấm để tìm.', sources: ['item:A1'] },
  { key: 'B1', name: { vi: 'Ô từ khoá' }, type: 'Textbox', logic: 'Nhập từ khoá.', facts: '- Tối đa: 100', gaps: '- Chưa nói về dấu cách', sources: ['item:B1', 'data:B1'] },
  { key: 'B2', name: { vi: 'Gợi ý' }, type: 'Text', section: 'B', logic: 'Hiện gợi ý.', noBox: 'không có trên thiết kế', added },
];
const PARTS = [part('ERRORS'), part('ROLES'), part('AC_CONTEXT', CONTEXT), part('BR-1')];
const AC21 = { key: 'AC-2.1', title: 'Không khớp', given: TABLE, when: 'bấm Tìm', then: '- không có kết quả', target: 'B1', waitQuestion: 'Q1', sources: ['AC-2'] };

const content = (screenDbId: string, onDesign: string[] = []) =>
  prisma.$transaction((tx) => buildReadingContent(tx, { screenDbId, onDesign: new Set(onDesign) }));
const nodeId = async (screenDbId: string, key: string) => (await prisma.node.findFirstOrThrow({ where: { screenId: screenDbId, externalKey: key } })).id;
const card = <T extends { key: string | null }>(r: { cards: T[] }, key: string) => r.cards.find((c) => c.key === key)!;

describe('buildReadingContent', () => {
  it('no source layer → undefined', async () => {
    const screen = await createTestScreen(projectId);
    expect(await content(screen.id)).toBeUndefined();
    expect((await buildBundle(screen.id, { lang: 'vi', reading: 'export' })).reading).toBeUndefined();
  });

  it('card order: items by section, box-less last in its section; parts in the reserved order, then rules', async () => {
    const screenDbId = await imported();
    await write({ items: ITEMS, parts: PARTS });
    const b1 = await nodeId(screenDbId, 'B1');
    const r = (await content(screenDbId, [b1]))!;
    expect(r.cards.map((c) => c.key)).toEqual(['A1', 'B1', 'B2', 'ROLES', 'ERRORS', 'BR-1']);
    expect(r.cards.map((c) => c.kind)).toEqual(['item', 'item', 'item', 'part', 'part', 'part']);
    expect(r.acContext!.vi).toBe(CONTEXT);
    expect(card(r, 'B1').nodeId).toBe(b1);
    expect(card(r, 'B2').nodeId).toBeNull();
    expect(card(r, 'B2').noBoxReason).toBe('không có trên thiết kế');
  });

  it('card content', async () => {
    const screenDbId = await imported();
    await write({ items: ITEMS, parts: PARTS });
    const r = (await content(screenDbId))!;
    const b1 = card(r, 'B1');
    expect(b1.facts.vi).toBe('- Tối đa: 100');
    expect(b1.gaps.vi).toBe('- Chưa nói về dấu cách');
    expect(b1.description.vi).toBe('Nhập từ khoá.');
    expect(b1.detail).toMatchObject({ required: false, max: '100' });
    expect(b1.name).toEqual({ vi: 'Ô từ khoá', ja: 'キーワード' });
    expect(b1.itemType).toBe('Textbox');
    expect(card(r, 'ROLES')).toMatchObject({ itemType: null, detail: null });
    expect(b1).toMatchObject({ state: 'current', changes: [], acks: [] });
    // Each element has its own meta: the source half fills them one by one.
    expect(b1.sources).not.toBe(card(r, 'A1').sources);
  });

  it('every AC and question appears exactly once', async () => {
    const screenDbId = await imported();
    await write({
      items: ITEMS,
      parts: PARTS,
      acs: [AC21],
      questions: [
        { key: 'I-1', item: 'ERRORS', body: 'Lỗi nào?', added },
        { key: 'I-2', body: 'Cả màn?', added },
      ],
    });
    const [a1, b1] = [await nodeId(screenDbId, 'A1'), await nodeId(screenDbId, 'B1')];
    const ac = (externalKey: string, number: number, targets: string[]) =>
      prisma.acceptanceCriterion.create({
        data: { screenId: screenDbId, externalKey, number, order: number, given: 'g', when: 'w', then: 't', targets: { create: targets.map((id) => ({ nodeId: id })) } },
      });
    await ac('AC-8', 8, [b1, a1]);
    await ac('AC-9', 9, []);
    const r = (await content(screenDbId))!;
    const acIds = [...r.cards.flatMap((c) => c.acs), ...r.screenGroup.acs].map((a) => a.id);
    const questionIds = [...r.cards.flatMap((c) => c.questions), ...r.screenGroup.questions].map((q) => q.id);
    const dbAcs = await prisma.acceptanceCriterion.findMany({ where: { screenId: screenDbId } });
    const dbQuestions = await prisma.question.findMany({ where: { screenId: screenDbId } });
    expect(acIds.sort()).toEqual(dbAcs.map((a) => a.id).sort());
    expect(questionIds.sort()).toEqual(dbQuestions.map((q) => q.id).sort());
    expect(card(r, 'A1').acs.map((a) => a.key)).toContain('AC-8');
    expect(card(r, 'B1').acs.map((a) => a.key)).not.toContain('AC-8');
    expect(r.screenGroup.acs.map((a) => a.key)).toEqual(['AC-9']);
    expect(card(r, 'ERRORS').questions.map((q) => q.key)).toEqual(['I-1']);
    expect(r.screenGroup.questions.map((q) => q.key).sort()).toEqual(['I-2', 'Q3']);
    expect(r.counts.acs).toBe(dbAcs.length);
    expect(r.counts.openQuestions).toBe(4);
  });

  it('a node left out of the spec (include: false) is no card; its ACs and questions still appear exactly once', async () => {
    const screenDbId = await imported();
    await write({ items: ITEMS, parts: PARTS, questions: [{ key: 'I-1', item: 'B1', body: 'Bỏ ô này?', added }] });
    const [a1, b1] = [await nodeId(screenDbId, 'A1'), await nodeId(screenDbId, 'B1')];
    await prisma.node.update({ where: { id: b1 }, data: { include: false } });
    await prisma.acceptanceCriterion.create({
      data: { screenId: screenDbId, externalKey: 'AC-8', number: 8, order: 8, given: 'g', when: 'w', then: 't', targets: { create: [{ nodeId: b1 }, { nodeId: a1 }] } },
    });
    const r = (await content(screenDbId, [a1, b1]))!;
    expect(r.cards.map((c) => c.key)).toEqual(['A1', 'B2', 'ROLES', 'ERRORS', 'BR-1']);
    const acIds = [...r.cards.flatMap((c) => c.acs), ...r.screenGroup.acs].map((a) => a.id);
    const questionIds = [...r.cards.flatMap((c) => c.questions), ...r.screenGroup.questions].map((q) => q.id);
    expect(acIds.sort()).toEqual((await prisma.acceptanceCriterion.findMany({ where: { screenId: screenDbId } })).map((a) => a.id).sort());
    expect(questionIds.sort()).toEqual((await prisma.question.findMany({ where: { screenId: screenDbId } })).map((q) => q.id).sort());
    // AC-2 targets only B1; AC-8 has a second target that is a card.
    expect(r.screenGroup.acs.map((a) => a.key)).toEqual(['AC-2']);
    expect(card(r, 'A1').acs.map((a) => a.key)).toContain('AC-8');
    expect(r.screenGroup.questions.map((q) => q.key).sort()).toEqual(['I-1', 'Q1', 'Q3']);
  });

  it('AC fields: title, the wait question, Markdown kept; not testable while it is open', async () => {
    const screenDbId = await imported();
    await write({ items: ITEMS, acs: [AC21] });
    const r = (await content(screenDbId))!;
    const ac = card(r, 'B1').acs.find((a) => a.key === 'AC-2.1')!;
    expect(ac).toMatchObject({ title: 'Không khớp', given: TABLE, when: 'bấm Tìm', then: '- không có kết quả', wait: { key: 'Q1', status: 'open' } });
    expect(r.counts).toMatchObject({ acs: 2, acsTestableNow: 1 });
    await prisma.question.updateMany({ where: { projectId, externalKey: 'sc1/Q1' }, data: { status: 'answered' } });
    expect((await content(screenDbId))!.counts.acsTestableNow).toBe(2);
  });

  it('closed questions are counted on their card, not listed; a closed screen question stays in the screen group', async () => {
    const screenDbId = await imported();
    await prisma.question.updateMany({ where: { projectId }, data: { status: 'closed' } });
    const r = (await content(screenDbId))!;
    expect(card(r, 'B1').questions).toEqual([]);
    expect(card(r, 'B1').closedQuestions).toBe(1);
    expect(r.screenGroup.questions.map((q) => [q.key, q.status])).toEqual([['Q3', 'closed']]);
    expect(r.counts.openQuestions).toBe(0);
  });

  it('issue crop and sides', async () => {
    const screenDbId = await imported();
    const sides = [
      { label: 'Bảng dữ liệu', quote: 'source of data:B1', piece: 'data:B1' },
      { label: 'Figma', quote: '50', url: 'https://figma.example/y' },
    ];
    const issue = { title: 'Dài tối đa?', context: 'Hai nơi khác nhau.', impact: 'QA không test được.', sides };
    await write({
      items: ITEMS,
      questions: [
        { key: 'I-1', item: 'B1', body: 'Chọn số nào?', issue, sources: ['data:B1'] },
        { key: 'I-2', body: 'Còn chỗ này?', issue: { ...issue, box: { designKey: 'list', x: 0.5, y: 0.5, w: 0.1, h: 0.1 } }, sources: ['data:B1'] },
      ],
    });
    const r = (await content(screenDbId))!;
    const b1 = await prisma.node.findFirstOrThrow({ where: { screenId: screenDbId, externalKey: 'B1' } });
    const list = await prisma.design.findFirstOrThrow({ where: { screenId: screenDbId, externalKey: 'list' } });
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, scope: 'sc1', key: 'data:B1' } });
    const i1 = card(r, 'B1').questions.find((q) => q.key === 'I-1')!;
    expect(i1.body.vi).toBe('Chọn số nào?');
    expect(i1.issue).toMatchObject({ title: 'Dài tối đa?', context: 'Hai nơi khác nhau.', impact: 'QA không test được.' });
    expect(i1.issue!.crop).toEqual({ designId: b1.designId, bbox: b1.bbox });
    expect(r.screenGroup.questions.find((q) => q.key === 'I-2')!.issue!.crop).toEqual({ designId: list.id, bbox: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 } });
    expect(i1.issue!.sides).toEqual([
      {
        label: 'Bảng dữ liệu',
        quote: 'source of data:B1',
        // One line: `L99` as in the link, not `L99-L99`.
        where: `${piece.path}:L${piece.lineStart}`,
        url: `${REPO}/blob/${C1}/${piece.path}?plain=1#L${piece.lineStart}`,
      },
      { label: 'Figma', quote: '50', url: 'https://figma.example/y', where: null },
    ]);
  });

  it('a piece side over several lines reads `Lstart-Lend`', async () => {
    const screenDbId = await imported();
    const piece = await prisma.sourcePiece.findFirstOrThrow({ where: { projectId, scope: 'sc1', key: 'data:B1' } });
    const side = { label: 'Bảng', quote: 'x', piece: 'data:B1', commit: C1, path: piece.path, lineStart: 4, lineEnd: 6, hash: piece.hash };
    await prisma.question.create({
      data: { projectId, screenId: screenDbId, number: 90, externalKey: 'sc1/I-90', status: 'open', priority: 'normal', body: { vi: 'b' }, answer: {}, issue: { title: 't', context: 'c', impact: 'i', sides: [side, side] } },
    });
    const q = (await content(screenDbId))!.screenGroup.questions.find((x) => x.key === 'I-90')!;
    expect(q.issue!.sides[0].where).toBe(`${piece.path}:L4-L6`);
  });

  it('a stored side url that is not http(s) is dropped: no href reaches the viewer', async () => {
    const screenDbId = await imported();
    // Written straight to the row: an old row or a path around the write schema.
    const sides = [
      { label: 'Xấu', quote: 'a', url: 'javascript:alert(1)' },
      { label: 'Dữ liệu', quote: 'b', url: 'data:text/html,<script>alert(1)</script>' },
      { label: 'Figma', quote: 'c', url: 'https://figma.example/y' },
    ];
    await prisma.question.create({
      data: { projectId, screenId: screenDbId, number: 91, externalKey: 'sc1/I-91', status: 'open', priority: 'normal', body: { vi: 'b' }, answer: {}, issue: { title: 't', context: 'c', impact: 'i', sides } },
    });
    const q = (await content(screenDbId))!.screenGroup.questions.find((x) => x.key === 'I-91')!;
    expect(q.issue!.sides.map((s) => s.url)).toEqual([null, null, 'https://figma.example/y']);
    expect(JSON.stringify(q.issue)).not.toMatch(/javascript:|data:text/);
  });
});

describe('an AC on several items', () => {
  async function twoTargets() {
    const screenDbId = await imported();
    await write({ items: ITEMS });
    const [a1, b1] = [await nodeId(screenDbId, 'A1'), await nodeId(screenDbId, 'B1')];
    await prisma.acceptanceCriterion.create({
      data: { screenId: screenDbId, externalKey: 'AC-8', number: 8, order: 8, given: 'g', when: 'w', then: 't', targets: { create: [{ nodeId: b1 }, { nodeId: a1 }] } },
    });
    return { screenDbId, a1, b1 };
  }

  it('sits once, under its first card, and names the other cards', async () => {
    const { screenDbId, b1 } = await twoTargets();
    const r = (await content(screenDbId))!;
    expect(card(r, 'A1').acs.find((a) => a.key === 'AC-8')!.alsoOn).toEqual([b1]);
    expect(card(r, 'B1').acs.map((a) => a.key)).not.toContain('AC-8');
    expect(card(r, 'B1').acs.every((a) => a.alsoOn === undefined)).toBe(true);
    expect(r.counts.acs).toBe(await prisma.acceptanceCriterion.count({ where: { screenId: screenDbId } }));
  });

  it('never names an item left out of the spec', async () => {
    const { screenDbId, b1 } = await twoTargets();
    await prisma.node.update({ where: { id: b1 }, data: { include: false } });
    const r = (await content(screenDbId))!;
    expect(card(r, 'A1').acs.find((a) => a.key === 'AC-8')!.alsoOn).toBeUndefined();
  });
});

describe('a screen made by hand (no source pieces)', () => {
  async function handMade(inProject = projectId) {
    const screen = await createTestScreen(inProject);
    const design = await createTestDesign(screen.id);
    const box = { x: 0.1, y: 0.1, w: 0.2, h: 0.1 };
    const item = await createTestNode(screen.id, { badgeNumber: 1, designId: design.id, bbox: box, anchorStatus: 'confirmed', ruleNumber: null });
    const placed = await createTestNode(screen.id, { badgeNumber: 2, designId: design.id, bbox: box, anchorStatus: 'suggested', ruleNumber: null });
    const rule = await createTestNode(screen.id, { badgeNumber: 3, specScope: 'screen', ruleNumber: 1, designId: null, bbox: null, anchorStatus: 'none' });
    await prisma.acceptanceCriterion.create({ data: { screenId: screen.id, number: 1, order: 1, given: 'g', when: 'w', then: 't', targets: { create: [{ nodeId: item.id }] } } });
    await prisma.acceptanceCriterion.create({ data: { screenId: screen.id, number: 2, order: 2, given: 'g', when: 'w', then: 't', status: 'suggested', targets: { create: [{ nodeId: rule.id }] } } });
    return { screen, item, placed, rule };
  }
  const withoutSource = (screenDbId: string, onDesign: string[]) =>
    prisma.$transaction((tx) => buildReadingContent(tx, { screenDbId, onDesign: new Set(onDesign), withoutSource: true }));

  it('gives cards, ACs and fallback codes, and nothing about a source', async () => {
    const { screen, item } = await handMade();
    const r = (await withoutSource(screen.id, [item.id]))!;
    expect(r).toMatchObject({ owned: false, source: null, warnings: [], pieces: {} });
    expect(r.cards.map((c) => c.key)).toEqual(['1', '2', 'BR-1']);
    expect(r.cards.every((c) => c.state === 'current')).toBe(true);
    expect(r.cards[0].acs.map((a) => a.key)).toEqual(['AC-1']);
    expect(r.cards[0].acs[0].suggested).toBeUndefined();
    expect(r.cards[2].acs[0]).toMatchObject({ key: 'AC-2', suggested: true });
    expect(r.counts).toMatchObject({ acs: 2, stale: 0, notRewritten: 0, notShown: 0 });
    expect(await content(screen.id)).toBeUndefined();
  });

  it('marks an item whose position is only suggested', async () => {
    const { screen, item } = await handMade();
    const r = (await withoutSource(screen.id, [item.id]))!;
    expect(r.cards.map((c) => c.unconfirmed)).toEqual([undefined, true, undefined]);
    expect(r.cards[1].nodeId).toBeNull();
  });

  it('has no source even in a project that syncs one', async () => {
    await imported();
    const { screen } = await handMade();
    expect((await withoutSource(screen.id, []))!.source).toBeNull();
  });

  it('gets the block on the view page, never in an export', async () => {
    const { screen } = await handMade();
    expect((await buildBundle(screen.id, { lang: 'vi', reading: 'view' })).reading!.cards).toHaveLength(3);
    expect((await buildBundle(screen.id, { lang: 'vi', reading: 'export' })).reading).toBeUndefined();
  });
});

describe('buildBundle with reading', () => {
  it('adds the block with the design nodes linked, only when asked', async () => {
    const screenDbId = await imported();
    await write({ items: ITEMS });
    expect('reading' in (await buildBundle(screenDbId, { lang: 'vi' }))).toBe(false);
    const bundle = await buildBundle(screenDbId, { lang: 'vi', reading: 'export' });
    const onDesign = new Set(bundle.nodes.map((n) => n.id));
    expect(onDesign.size).toBeGreaterThan(0);
    for (const c of bundle.reading!.cards) expect(c.nodeId).toBe(onDesign.has(c.id) ? c.id : null);
  });

  it('resolves refs written in the block, and scrubs shared labels for a customer', async () => {
    const screenDbId = await imported();
    await write({ items: ITEMS, acs: [{ ...AC21, then: 'theo [@Luật mượn](spec:shared/s1)' }] });
    const graph = { describe: () => null, logicOf: () => null, incoming: () => [], incomingToScreen: () => [] };
    const refs = { graph: graph as never, languages: ['vi'], audience: 'customer' as const, hrefFor: () => undefined };
    const bundle = await buildBundle(screenDbId, { lang: 'vi', reading: 'export', refs });
    expect(bundle.refs!.targets['shared:s1']).toMatchObject({ kind: 'shared', broken: true });
    expect(JSON.stringify(bundle.reading)).not.toContain('Luật mượn');
  });
});

describe('buildBundle: a reading block that fails to build', () => {
  /** A stored issue the block cannot read (`sides` is no list): building the block throws. */
  async function broken() {
    const screenDbId = await imported();
    await write({ items: ITEMS });
    await prisma.question.create({
      data: { projectId, screenId: screenDbId, number: 92, externalKey: 'sc1/I-92', status: 'open', priority: 'normal', body: { vi: 'bí mật' }, answer: {}, issue: { title: 'nội dung riêng', sides: 5 } },
    });
    return screenDbId;
  }

  it('the view page gets the bundle without `reading`, and the error is logged with the screen id only', async () => {
    const screenDbId = await broken();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const bundle = await buildBundle(screenDbId, { lang: 'vi', reading: 'view' });
      expect('reading' in bundle).toBe(false);
      expect(bundle.nodes.length).toBeGreaterThan(0);
      expect(log).toHaveBeenCalledTimes(1);
      const logged = log.mock.calls[0].map((a) => (a instanceof Error ? `${a.name}` : String(a))).join(' ');
      expect(logged).toContain(screenDbId);
      expect(logged).not.toContain('nội dung riêng');
      expect(logged).not.toContain('bí mật');
    } finally {
      log.mockRestore();
    }
  });

  it('the export rejects: the person asked for that file', async () => {
    const screenDbId = await broken();
    await expect(buildBundle(screenDbId, { lang: 'vi', reading: 'export' })).rejects.toThrow();
  });

  it('the view page waits briefly for a connection; the export may wait long (both may run 60 s)', async () => {
    const screenDbId = await imported();
    const tx = vi.spyOn(prisma, '$transaction');
    try {
      await buildBundle(screenDbId, { lang: 'vi', reading: 'view' });
      await buildBundle(screenDbId, { lang: 'vi', reading: 'export' });
      const options = tx.mock.calls.map((c) => c[1]);
      expect(options).toEqual([
        { timeout: 60_000, maxWait: 5_000 },
        { timeout: 60_000, maxWait: 60_000 },
      ]);
    } finally {
      tx.mockRestore();
    }
  });
});
