import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { acCountsByNode, acPreviewByNode, acSummaryForScreen, listAcCore } from '@/lib/ac/ac-read-core';
import { AC_CONFLICT } from '@/lib/ac/ac-errors';
import { createAcCore, moveAcCore, setFixtureCore, updateAcCore, type AcAuthor } from '@/lib/ac/ac-write-core';
import { createTestNode, createTestProject, createTestScreen, createTestSection, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const item = (over: Record<string, unknown> = {}) => ({ given: 'g', when: 'w', then: 't', targetIds: [] as string[], ...over });

async function setup() {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const ui: AcAuthor = { actorId: user.id, via: 'ui' };
  const agent: AcAuthor = { actorId: user.id, via: 'agent' };
  return { screen, ui, agent };
}

async function make(ui: AcAuthor, screenId: string, over: Record<string, unknown> = {}) {
  const r = await createAcCore(ui, screenId, [item(over)]);
  if (!r.success) throw new Error(r.error);
  return r.data[0].id;
}
const stamp = async (id: string) => (await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id } })).updatedAt.toISOString();

describe('listAcCore', () => {
  beforeEach(resetUnitTestDb);

  it('groups by section order then order; no-section last', async () => {
    const { screen, ui } = await setup();
    const s1 = await createTestSection(screen.id, { code: 'A', order: 2 });
    const s2 = await createTestSection(screen.id, { code: 'B', order: 1 });
    const a = await make(ui, screen.id, { sectionId: s1.id });
    const b = await make(ui, screen.id, {});
    const c = await make(ui, screen.id, { sectionId: s2.id });
    const d = await make(ui, screen.id, { sectionId: s1.id });
    const r = await listAcCore(screen.id);
    expect(r.items.map((i) => i.id)).toEqual([c, a, d, b]);
    expect(r.fixture).toBeNull();
  });

  it('filters by nodeId and status; uncoveredRules ignores filter', async () => {
    const { screen, ui, agent } = await setup();
    const r1 = await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 1, badgeNumber: 1 });
    await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 2, badgeNumber: 2 });
    await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 3, badgeNumber: 3, include: false });
    await createTestNode(screen.id, { specScope: 'node', badgeNumber: 4 });
    const a = await make(ui, screen.id, { targetIds: [r1.id] });
    const ag = await createAcCore(agent, screen.id, [item()]);
    if (!ag.success) throw new Error('x');
    const byNode = await listAcCore(screen.id, { nodeId: r1.id });
    expect(byNode.items.map((i) => i.id)).toEqual([a]);
    expect(byNode.items[0].targets.map((t) => t.code)).toEqual(['BR-1']);
    const sug = await listAcCore(screen.id, { status: 'suggested' });
    expect(sug.items.map((i) => i.id)).toEqual([ag.data[0].id]);
    expect(sug.uncoveredRules.map((u) => u.code)).toEqual(['BR-2']);
  });

  it('lastEditedAt is max of AC and fixture, null when none', async () => {
    const { screen, ui } = await setup();
    expect((await listAcCore(screen.id)).lastEditedAt).toBeNull();
    await make(ui, screen.id);
    await new Promise((r) => setTimeout(r, 5));
    const f = await setFixtureCore(ui, screen.id, 'body', null);
    if (!f.success) throw new Error('x');
    const r = await listAcCore(screen.id);
    expect(r.lastEditedAt).toBe(f.data.updatedAt);
    expect(r.fixture?.body).toBe('body');
  });

  it('lastEditedAt is the AC stamp when an AC is newer than the fixture', async () => {
    const { screen, ui } = await setup();
    await setFixtureCore(ui, screen.id, 'body', null);
    await new Promise((r) => setTimeout(r, 5));
    const a = await make(ui, screen.id);
    expect((await listAcCore(screen.id)).lastEditedAt).toBe(await stamp(a));
  });

  it('deleting a section moves its AC to no-section, still listed', async () => {
    const { screen, ui } = await setup();
    const s = await createTestSection(screen.id);
    const a = await make(ui, screen.id, { sectionId: s.id });
    await prisma.section.delete({ where: { id: s.id } });
    const r = await listAcCore(screen.id);
    expect(r.items.map((i) => i.id)).toEqual([a]);
    expect(r.items[0].sectionId).toBeNull();
  });

  it('summary and counts', async () => {
    const { screen, ui, agent } = await setup();
    const r1 = await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 1, badgeNumber: 1 });
    await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 2, badgeNumber: 2 });
    await make(ui, screen.id, { targetIds: [r1.id] });
    await make(ui, screen.id, { targetIds: [r1.id] });
    await createAcCore(agent, screen.id, [item()]);
    const s = await acSummaryForScreen(screen.id);
    expect(s.total).toBe(3);
    expect(s.suggested).toBe(1);
    expect(s.uncoveredRules.map((u) => u.code)).toEqual(['BR-2']);
    expect((await acCountsByNode(screen.id)).get(r1.id)).toBe(2);
  });
});

describe('moveAcCore', () => {
  beforeEach(resetUnitTestDb);

  it('up at head is a no-op success', async () => {
    const { screen, ui } = await setup();
    const a = await make(ui, screen.id);
    await make(ui, screen.id);
    const r = await moveAcCore(ui, a, { direction: 'up' }, await stamp(a));
    expect(r.success).toBe(true);
    expect((await listAcCore(screen.id)).items[0].id).toBe(a);
  });

  it('swaps within the same section, keeps number, no revision', async () => {
    const { screen, ui } = await setup();
    const s = await createTestSection(screen.id);
    const a = await make(ui, screen.id, { sectionId: s.id });
    await make(ui, screen.id); // no-section in between must not be a neighbour
    const c = await make(ui, screen.id, { sectionId: s.id });
    const r = await moveAcCore(ui, c, { direction: 'up' }, await stamp(c));
    expect(r.success && r.data.number).toBe(3);
    expect((await listAcCore(screen.id)).items.slice(0, 2).map((i) => i.id)).toEqual([c, a]);
    expect(await prisma.acRevision.count({ where: { acId: c } })).toBe(1);
    const d = await moveAcCore(ui, c, { direction: 'down' }, await stamp(c));
    expect(d.success).toBe(true);
    expect((await listAcCore(screen.id)).items.slice(0, 2).map((i) => i.id)).toEqual([a, c]);
  });

  it('changing section appends to the new group with a revision', async () => {
    const { screen, ui } = await setup();
    const s = await createTestSection(screen.id);
    const a = await make(ui, screen.id);
    const b = await make(ui, screen.id, { sectionId: s.id });
    const r = await moveAcCore(ui, a, { sectionId: s.id }, await stamp(a));
    expect(r.success && r.data.sectionId).toBe(s.id);
    expect((await listAcCore(screen.id)).items.map((i) => i.id)).toEqual([b, a]);
    expect(await prisma.acRevision.count({ where: { acId: a } })).toBe(2);
  });

  it('conflict on stale stamp; foreign section rejected', async () => {
    const { screen, ui } = await setup();
    const other = await createTestScreen(screen.projectId);
    const foreign = await createTestSection(other.id);
    const a = await make(ui, screen.id);
    const stale = await moveAcCore(ui, a, { direction: 'down' }, '2000-01-01T00:00:00.000Z');
    expect(stale.success).toBe(false);
    const bad = await moveAcCore(ui, a, { sectionId: foreign.id }, await stamp(a));
    expect(bad.success).toBe(false);
  });

  it('swap preserves the neighbour stamp so its pending edit still succeeds', async () => {
    const { screen, ui } = await setup();
    const a = await make(ui, screen.id);
    const b = await make(ui, screen.id);
    const oldB = await stamp(b);
    await new Promise((r) => setTimeout(r, 5));
    const m = await moveAcCore(ui, a, { direction: 'down' }, await stamp(a));
    expect(m.success).toBe(true);
    expect(await stamp(b)).toBe(oldB);
    const u = await updateAcCore(ui, b, { then: 'x' }, oldB);
    expect(u.success).toBe(true);
  });

  it('down at the tail is a no-op success', async () => {
    const { screen, ui } = await setup();
    await make(ui, screen.id);
    const b = await make(ui, screen.id);
    const r = await moveAcCore(ui, b, { direction: 'down' }, await stamp(b));
    expect(r.success).toBe(true);
    expect((await listAcCore(screen.id)).items[1].id).toBe(b);
  });

  it('moving to sectionId null puts it last in the null group', async () => {
    const { screen, ui } = await setup();
    const s = await createTestSection(screen.id);
    const a = await make(ui, screen.id, { sectionId: s.id });
    const n1 = await make(ui, screen.id);
    const r = await moveAcCore(ui, a, { sectionId: null }, await stamp(a));
    expect(r.success && r.data.sectionId).toBeNull();
    expect((await listAcCore(screen.id)).items.map((i) => i.id)).toEqual([n1, a]);
  });

  it('stale stamp on the section-move path conflicts', async () => {
    const { screen, ui } = await setup();
    const s = await createTestSection(screen.id);
    const a = await make(ui, screen.id);
    const r = await moveAcCore(ui, a, { sectionId: s.id }, '2000-01-01T00:00:00.000Z');
    expect(!r.success && r.error).toBe(AC_CONFLICT);
  });
});

describe('acPreviewByNode', () => {
  beforeEach(resetUnitTestDb);

  it('caps at 5 per node in list order, omits nodes without AC, truncates then', async () => {
    const { screen, ui } = await setup();
    const n1 = await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 1, badgeNumber: 1 });
    const n2 = await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 2, badgeNumber: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await make(ui, screen.id, { targetIds: [n1.id], then: i === 0 ? 'x'.repeat(100) : `t${i}` }));
    const m = await acPreviewByNode(screen.id);
    expect(m.has(n2.id)).toBe(false);
    const list = m.get(n1.id)!;
    expect(list).toHaveLength(5);
    expect(list.map((p) => p.then).slice(1)).toEqual(['t1', 't2', 't3', 't4']);
    expect(list[0].then).toBe('x'.repeat(80) + '…');
    expect(list[0].code).toMatch(/^AC-\d+$/);
    expect((await acCountsByNode(screen.id)).get(n1.id)).toBe(7);
    expect(ids).toHaveLength(7);
  });

  it('shows a list and a table as one readable line, without their marks', async () => {
    const { screen, ui } = await setup();
    const node = await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 1, badgeNumber: 1 });
    await make(ui, screen.id, { targetIds: [node.id], then: '- Danh sách có `X`\n- **Không** có Y\n\n| a | b |\n|---|---|\n| 1 | 2 |' });
    expect((await acPreviewByNode(screen.id)).get(node.id)![0].then).toBe('Danh sách có X · Không có Y · a · b · 1 · 2');
  });
});
