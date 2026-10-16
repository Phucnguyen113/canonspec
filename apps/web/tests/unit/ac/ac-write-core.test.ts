import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import {
  confirmAcCore,
  createAcCore,
  deleteAcCore,
  setFixtureCore,
  moveAcCore,
  updateAcCore,
  type AcAuthor,
} from '@/lib/ac/ac-write-core';
import {
  AC_BATCH_TOO_LARGE,
  AC_CONFIRMED_DELETE_UI_ONLY,
  AC_CONFLICT,
  AC_EMPTY_FIELD,
  AC_INVALID_INPUT,
  AC_TARGET_OUTSIDE_SCREEN,
} from '@/lib/ac/ac-errors';
import { createTestNode, createTestProject, createTestScreen, createTestSection, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const item = (over: Record<string, unknown> = {}) => ({ given: 'g', when: 'w', then: 't', targetIds: [] as string[], ...over });

async function setup(status?: string) {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status });
  const ui: AcAuthor = { actorId: user.id, via: 'ui' };
  const agent: AcAuthor = { actorId: user.id, via: 'agent' };
  return { user, project, screen, ui, agent };
}

describe('ac-write-core', () => {
  beforeEach(resetUnitTestDb);

  it('numbers across batches and orders increase', async () => {
    const { screen, ui } = await setup();
    const a = await createAcCore(ui, screen.id, [item(), item()]);
    const b = await createAcCore(ui, screen.id, [item()]);
    expect(a.success && a.data.map((d) => d.code)).toEqual(['AC-1', 'AC-2']);
    expect(b.success && b.data.map((d) => d.code)).toEqual(['AC-3']);
    const rows = await prisma.acceptanceCriterion.findMany({ where: { screenId: screen.id }, orderBy: { number: 'asc' } });
    expect(rows.map((r) => r.order)).toEqual([...rows.map((r) => r.order)].sort((x, y) => x - y));
    expect(new Set(rows.map((r) => r.order)).size).toBe(3);
  });

  it('5 parallel creates yield 5 distinct numbers', async () => {
    const { screen, ui } = await setup();
    const rs = await Promise.all(Array.from({ length: 5 }, () => createAcCore(ui, screen.id, [item()])));
    expect(rs.every((r) => r.success)).toBe(true);
    const rows = await prisma.acceptanceCriterion.findMany({ where: { screenId: screen.id } });
    expect(new Set(rows.map((r) => r.number)).size).toBe(5);
  });

  it('works on an approved screen (create, update, fixture)', async () => {
    const { screen, ui } = await setup('approved');
    const c = await createAcCore(ui, screen.id, [item()]);
    expect(c.success).toBe(true);
    if (!c.success) return;
    const row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: c.data[0].id } });
    const u = await updateAcCore(ui, row.id, { then: 'x' }, row.updatedAt.toISOString());
    expect(u.success).toBe(true);
    expect((await setFixtureCore(ui, screen.id, 'body', null)).success).toBe(true);
  });

  it('status follows author via', async () => {
    const { screen, ui, agent } = await setup();
    const a = await createAcCore(agent, screen.id, [item()]);
    const b = await createAcCore(ui, screen.id, [item()]);
    if (!a.success || !b.success) throw new Error('fail');
    expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: a.data[0].id } })).status).toBe('suggested');
    expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: b.data[0].id } })).status).toBe('confirmed');
  });

  it('51 items -> AC_BATCH_TOO_LARGE, nothing written', async () => {
    const { screen, agent } = await setup();
    const r = await createAcCore(agent, screen.id, Array.from({ length: 51 }, () => item()));
    expect(r).toEqual({ success: false, error: AC_BATCH_TOO_LARGE });
    expect(await prisma.acceptanceCriterion.count()).toBe(0);
  });

  it('blank field in one of 3 -> AC_EMPTY_FIELD, nothing written', async () => {
    const { screen, agent } = await setup();
    const r = await createAcCore(agent, screen.id, [item(), item({ given: '  ' }), item()]);
    expect(r).toEqual({ success: false, error: AC_EMPTY_FIELD });
    expect(await prisma.acceptanceCriterion.count()).toBe(0);
  });

  it('trims fields and dedupes targetIds', async () => {
    const { screen, ui } = await setup();
    const n = await createTestNode(screen.id);
    const r = await createAcCore(ui, screen.id, [item({ given: '  hi  ', targetIds: [n.id, n.id] })]);
    if (!r.success) throw new Error(r.error);
    const row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: r.data[0].id }, include: { targets: true } });
    expect(row.given).toBe('hi');
    expect(row.targets).toHaveLength(1);
  });

  it('target on another screen -> AC_TARGET_OUTSIDE_SCREEN, nothing written', async () => {
    const { screen, project, ui } = await setup();
    const other = await createTestScreen(project.id);
    const n = await createTestNode(other.id);
    const r = await createAcCore(ui, screen.id, [item(), item({ targetIds: [n.id] })]);
    expect(r).toEqual({ success: false, error: AC_TARGET_OUTSIDE_SCREEN });
    expect(await prisma.acceptanceCriterion.count()).toBe(0);
  });

  it('section must belong to the screen', async () => {
    const { screen, project, ui } = await setup();
    const other = await createTestScreen(project.id);
    const sec = await createTestSection(other.id);
    const r = await createAcCore(ui, screen.id, [item({ sectionId: sec.id })]);
    expect(r.success).toBe(false);
    expect(await prisma.acceptanceCriterion.count()).toBe(0);
  });

  it('update with stale expectedUpdatedAt -> AC_CONFLICT', async () => {
    const { screen, ui } = await setup();
    const c = await createAcCore(ui, screen.id, [item()]);
    if (!c.success) throw new Error('fail');
    const row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: c.data[0].id } });
    const stale = row.updatedAt.toISOString();
    const first = await updateAcCore(ui, row.id, { then: 'a' }, stale);
    expect(first.success).toBe(true);
    const second = await updateAcCore(ui, row.id, { then: 'b' }, stale);
    expect(second).toEqual({ success: false, error: AC_CONFLICT });
  });

  it('agent edit of confirmed -> suggested; ui edit keeps confirmed', async () => {
    const { screen, ui, agent } = await setup();
    const c = await createAcCore(ui, screen.id, [item()]);
    if (!c.success) throw new Error('fail');
    const id = c.data[0].id;
    let row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id } });
    const u1 = await updateAcCore(ui, id, { then: 'ui' }, row.updatedAt.toISOString());
    expect(u1.success && u1.data.status).toBe('confirmed');
    row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id } });
    const u2 = await updateAcCore(agent, id, { then: 'ag' }, row.updatedAt.toISOString());
    expect(u2.success && u2.data.status).toBe('suggested');
  });

  it('confirm with one stale item -> AC_CONFLICT, both stay suggested', async () => {
    const { screen, ui, agent } = await setup();
    const c = await createAcCore(agent, screen.id, [item(), item()]);
    if (!c.success) throw new Error('fail');
    const rows = await prisma.acceptanceCriterion.findMany({ where: { screenId: screen.id }, orderBy: { number: 'asc' } });
    const stale = new Date(rows[1].updatedAt.getTime() - 5000).toISOString();
    const r = await confirmAcCore(ui, [
      { id: rows[0].id, expectedUpdatedAt: rows[0].updatedAt.toISOString() },
      { id: rows[1].id, expectedUpdatedAt: stale },
    ]);
    expect(r).toEqual({ success: false, error: AC_CONFLICT });
    const after = await prisma.acceptanceCriterion.findMany({ where: { screenId: screen.id } });
    expect(after.every((x) => x.status === 'suggested')).toBe(true);
    const ok = await confirmAcCore(ui, rows.map((x) => ({ id: x.id, expectedUpdatedAt: x.updatedAt.toISOString() })));
    expect(ok).toEqual({ success: true, data: { confirmed: 2 } });
  });

  it('agent cannot delete confirmed; ui can', async () => {
    const { screen, ui, agent } = await setup();
    const c = await createAcCore(ui, screen.id, [item()]);
    if (!c.success) throw new Error('fail');
    const id = c.data[0].id;
    expect(await deleteAcCore(agent, id)).toEqual({ success: false, error: AC_CONFIRMED_DELETE_UI_ONLY });
    expect(await deleteAcCore(ui, id)).toEqual({ success: true, data: { id } });
    expect(await prisma.acceptanceCriterion.count()).toBe(0);
  });

  it('one AcRevision per create/update/confirm', async () => {
    const { screen, ui, agent } = await setup();
    const c = await createAcCore(agent, screen.id, [item()]);
    if (!c.success) throw new Error('fail');
    const id = c.data[0].id;
    expect(await prisma.acRevision.count({ where: { acId: id } })).toBe(1);
    let row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id } });
    await updateAcCore(agent, id, { then: 'z' }, row.updatedAt.toISOString());
    expect(await prisma.acRevision.count({ where: { acId: id } })).toBe(2);
    row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id } });
    await confirmAcCore(ui, [{ id, expectedUpdatedAt: row.updatedAt.toISOString() }]);
    expect(await prisma.acRevision.count({ where: { acId: id } })).toBe(3);
  });

  it('deleting a target node keeps the AC with empty targetIds', async () => {
    const { screen, ui } = await setup();
    const n = await createTestNode(screen.id);
    const c = await createAcCore(ui, screen.id, [item({ targetIds: [n.id] })]);
    if (!c.success) throw new Error('fail');
    await prisma.node.delete({ where: { id: n.id } });
    const row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: c.data[0].id }, include: { targets: true } });
    expect(row.targets).toEqual([]);
  });

  it('setFixtureCore upserts with the right stamp', async () => {
    const { screen, ui } = await setup();
    const a = await setFixtureCore(ui, screen.id, 'a', null);
    if (!a.success) throw new Error('x');
    const r = await setFixtureCore(ui, screen.id, 'b', a.data.updatedAt);
    expect(r.success).toBe(true);
    expect((await prisma.screenFixture.findUniqueOrThrow({ where: { screenId: screen.id } })).body).toBe('b');
  });

  it('setFixtureCore: null stamp when a fixture exists -> AC_CONFLICT, unchanged', async () => {
    const { screen, ui } = await setup();
    await setFixtureCore(ui, screen.id, 'a', null);
    const r = await setFixtureCore(ui, screen.id, 'b', null);
    expect(r).toEqual({ success: false, error: AC_CONFLICT });
    expect((await prisma.screenFixture.findUniqueOrThrow({ where: { screenId: screen.id } })).body).toBe('a');
  });

  it('setFixtureCore: stale stamp -> AC_CONFLICT, unchanged', async () => {
    const { screen, ui } = await setup();
    const a = await setFixtureCore(ui, screen.id, 'a', null);
    if (!a.success) throw new Error('x');
    await new Promise((r) => setTimeout(r, 5));
    await setFixtureCore(ui, screen.id, 'b', a.data.updatedAt);
    const r = await setFixtureCore(ui, screen.id, 'c', a.data.updatedAt);
    expect(r).toEqual({ success: false, error: AC_CONFLICT });
    expect((await prisma.screenFixture.findUniqueOrThrow({ where: { screenId: screen.id } })).body).toBe('b');
  });

  it('setFixtureCore: a stamp when no fixture exists -> AC_CONFLICT', async () => {
    const { screen, ui } = await setup();
    const r = await setFixtureCore(ui, screen.id, 'a', new Date().toISOString());
    expect(r).toEqual({ success: false, error: AC_CONFLICT });
    expect(await prisma.screenFixture.count()).toBe(0);
  });

  it('updateAcCore: a section change lands at the end of the screen order', async () => {
    const { screen, ui } = await setup();
    const sec = await createTestSection(screen.id);
    const c = await createAcCore(ui, screen.id, [item(), item(), item()]);
    if (!c.success) throw new Error('x');
    const first = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: c.data[0].id } });
    const r = await updateAcCore(ui, first.id, { sectionId: sec.id }, first.updatedAt.toISOString());
    expect(r.success).toBe(true);
    const rows = await prisma.acceptanceCriterion.findMany({ where: { screenId: screen.id } });
    const moved = rows.find((x) => x.id === first.id)!;
    expect(moved.sectionId).toBe(sec.id);
    expect(moved.order).toBe(Math.max(...rows.map((x) => x.order)));
    expect(rows.filter((x) => x.order === moved.order)).toHaveLength(1);
  });

  it('updateAcCore: an unchanged sectionId keeps the order', async () => {
    const { screen, ui } = await setup();
    const c = await createAcCore(ui, screen.id, [item(), item()]);
    if (!c.success) throw new Error('x');
    const first = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: c.data[0].id } });
    await updateAcCore(ui, first.id, { sectionId: null, then: 'z' }, first.updatedAt.toISOString());
    expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: first.id } })).order).toBe(first.order);
  });

  describe('length caps', () => {
    const big = (n: number) => 'x'.repeat(n);
    it('create: 4001 chars in any of given/when/then -> AC_INVALID_INPUT, nothing written; 4000 ok', async () => {
      const { screen, ui } = await setup();
      for (const f of ['given', 'when', 'then']) {
        expect(await createAcCore(ui, screen.id, [item(), item({ [f]: big(4001) })])).toEqual({ success: false, error: AC_INVALID_INPUT });
      }
      expect(await prisma.acceptanceCriterion.count()).toBe(0);
      expect((await createAcCore(ui, screen.id, [item({ given: big(4000) })])).success).toBe(true);
    });
    it('update: over-long field -> AC_INVALID_INPUT', async () => {
      const { screen, ui } = await setup();
      const c = await createAcCore(ui, screen.id, [item()]);
      if (!c.success) throw new Error('x');
      const row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: c.data[0].id } });
      expect(await updateAcCore(ui, row.id, { then: big(4001) }, row.updatedAt.toISOString())).toEqual({ success: false, error: AC_INVALID_INPUT });
    });
    it('fixture: 20001 chars -> AC_INVALID_INPUT; 20000 ok', async () => {
      const { screen, ui } = await setup();
      expect(await setFixtureCore(ui, screen.id, big(20001), null)).toEqual({ success: false, error: AC_INVALID_INPUT });
      expect(await prisma.screenFixture.count()).toBe(0);
      expect((await setFixtureCore(ui, screen.id, big(20000), null)).success).toBe(true);
    });
  });

  describe('untrusted input validation', () => {
    it('create rejects an invalid verify and writes nothing for the whole batch', async () => {
      const { screen, ui } = await setup();
      const r = await createAcCore(ui, screen.id, [item(), item({ verify: 'bogus' })]);
      expect(r).toEqual({ success: false, error: AC_INVALID_INPUT });
      expect(await prisma.acceptanceCriterion.count()).toBe(0);
    });

    it('update rejects an invalid verify', async () => {
      const { screen, ui } = await setup();
      const c = await createAcCore(ui, screen.id, [item()]);
      if (!c.success) throw new Error('setup');
      const row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: c.data[0].id } });
      const r = await updateAcCore(ui, row.id, { verify: 'nope' as never }, row.updatedAt.toISOString());
      expect(r).toEqual({ success: false, error: AC_INVALID_INPUT });
      expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: row.id } })).verify).toBe(row.verify);
    });

    it.each([[{ direction: 'sideways' }], [{}], [{ sectionId: undefined }], [null], [{ direction: 'up', sectionId: null }]])(
      'move rejects malformed shape %j',
      async (bad) => {
        const { screen, ui } = await setup();
        const c = await createAcCore(ui, screen.id, [item(), item()]);
        if (!c.success) throw new Error('setup');
        const row = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: c.data[1].id } });
        const r = await moveAcCore(ui, row.id, bad as never, row.updatedAt.toISOString());
        expect(r).toEqual({ success: false, error: AC_INVALID_INPUT });
        const after = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: row.id } });
        expect(after.order).toBe(row.order);
        expect(after.sectionId).toBe(row.sectionId);
      },
    );
  });
});
