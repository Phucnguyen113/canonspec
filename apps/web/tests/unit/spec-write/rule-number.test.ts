import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createSpecItemCore, setSpecScopeCore } from '@/lib/spec-write/spec-items-core';
import {
  actorFor,
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestUser,
  loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup() {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  return { project, screen, actor: actorFor(user) };
}

async function createRule(actor: ReturnType<typeof actorFor>, screenId: string, name = 'Rule') {
  const r = await createSpecItemCore(actor, screenId, { itemName: loc(name), itemType: 'Text', specScope: 'screen' });
  if (!r.success) throw new Error(r.error);
  return r.data.node;
}

const ruleNumberOf = async (id: string) =>
  (await prisma.node.findUniqueOrThrow({ where: { id } })).ruleNumber;

describe('Node.ruleNumber allocation', () => {
  beforeEach(resetUnitTestDb);

  it('cấp BR mới khi tạo quy tắc', async () => {
    const { screen, actor } = await setup();
    const a = await createRule(actor, screen.id);
    const b = await createRule(actor, screen.id);
    expect(a.ruleNumber).toBe(1);
    expect(b.ruleNumber).toBe(2);
  });

  it('item trên ảnh không có số', async () => {
    const { screen, actor } = await setup();
    const r = await createSpecItemCore(actor, screen.id, { itemName: loc('X'), itemType: 'Text', specScope: 'node' });
    if (!r.success) throw new Error(r.error);
    expect(r.data.node.ruleNumber).toBeNull();
  });

  it('chuyển node → quy tắc cấp số', async () => {
    const { screen, actor } = await setup();
    await createRule(actor, screen.id);
    await createRule(actor, screen.id);
    const n = await createTestNode(screen.id, { badgeNumber: 7 });
    const r = await setSpecScopeCore(actor, screen.id, [n.id], 'screen');
    expect(r.success).toBe(true);
    expect(await ruleNumberOf(n.id)).toBe(3);
  });

  it('chuyển qua lại giữ số cũ', async () => {
    const { screen, actor } = await setup();
    await createRule(actor, screen.id);
    await createRule(actor, screen.id);
    const third = await createRule(actor, screen.id);
    expect((await setSpecScopeCore(actor, screen.id, [third.id], 'node')).success).toBe(true);
    expect(await ruleNumberOf(third.id)).toBe(3);
    expect((await setSpecScopeCore(actor, screen.id, [third.id], 'screen')).success).toBe(true);
    expect(await ruleNumberOf(third.id)).toBe(3);
  });

  it('không tái dùng số còn bị giữ', async () => {
    const { screen, actor } = await setup();
    await createRule(actor, screen.id);
    const second = await createRule(actor, screen.id);
    expect((await setSpecScopeCore(actor, screen.id, [second.id], 'node')).success).toBe(true);
    const next = await createRule(actor, screen.id);
    expect(next.ruleNumber).toBe(3);
  });

  it('tạo đồng thời ra số khác nhau', async () => {
    const { screen, actor } = await setup();
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        createSpecItemCore(actor, screen.id, { itemName: loc(`R${i}`), itemType: 'Text', specScope: 'screen' }),
      ),
    );
    const numbers = results.map((r) => {
      if (!r.success) throw new Error(r.error);
      return r.data.node.ruleNumber;
    });
    expect([...numbers].sort((x, y) => (x ?? 0) - (y ?? 0))).toEqual([1, 2, 3, 4, 5]);
  });

  it('chuyển hàng loạt cấp số theo thứ tự badge', async () => {
    const { screen, actor } = await setup();
    const n5 = await createTestNode(screen.id, { badgeNumber: 5 });
    const n2 = await createTestNode(screen.id, { badgeNumber: 2 });
    const n9 = await createTestNode(screen.id, { badgeNumber: 9 });
    const r = await setSpecScopeCore(actor, screen.id, [n5.id, n2.id, n9.id], 'screen');
    expect(r.success).toBe(true);
    expect(await ruleNumberOf(n2.id)).toBe(1);
    expect(await ruleNumberOf(n5.id)).toBe(2);
    expect(await ruleNumberOf(n9.id)).toBe(3);
  });
});

describe('ruleNumber backfill SQL', () => {
  beforeEach(resetUnitTestDb);

  it('đánh số theo badge trong từng màn', async () => {
    const project = await createTestProject();
    const s1 = await createTestScreen(project.id);
    const s2 = await createTestScreen(project.id);
    const a = await createTestNode(s1.id, { specScope: 'screen', badgeNumber: 7 });
    const b = await createTestNode(s1.id, { specScope: 'screen', badgeNumber: 3 });
    const c = await createTestNode(s1.id, { specScope: 'screen', badgeNumber: 12 });
    const d = await createTestNode(s2.id, { specScope: 'screen', badgeNumber: 4 });
    const plain = await createTestNode(s2.id, { specScope: 'node', badgeNumber: 1 });

    const sql = readFileSync(
      join(__dirname, '../../../prisma/migrations/20261016120000_node_rule_number/migration.sql'),
      'utf8',
    );
    const m = sql.match(/-- backfill:start\n([\s\S]*?)-- backfill:end/);
    expect(m).not.toBeNull();
    await prisma.$executeRawUnsafe(m![1]);

    expect(await ruleNumberOf(a.id)).toBe(2);
    expect(await ruleNumberOf(b.id)).toBe(1);
    expect(await ruleNumberOf(c.id)).toBe(3);
    expect(await ruleNumberOf(d.id)).toBe(1);
    expect(await ruleNumberOf(plain.id)).toBeNull();
  });
});
