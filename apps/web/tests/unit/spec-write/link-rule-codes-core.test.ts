import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatRefTargetLabel } from '@screen-spec/shared';
import { prisma } from '@/lib/prisma';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { linkSpecToSharedCore } from '@/lib/spec-write/shared-spec-core';
import { linkPlainRuleCodesCore } from '@/lib/spec-write/link-rule-codes-core';
import { actorFor, createTestNode, createTestSharedSpec, createTestProject, createTestScreen, createTestSpec, createTestUser, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup(screenStatus?: string) {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: screenStatus });
  const rule = await createTestNode(screen.id, {
    specScope: 'screen',
    ruleNumber: 2,
    badgeNumber: 1,
    itemName: { vi: 'Ẩn nút', en: 'Hide button', ja: 'ボタン非表示' },
  });
  const node = await createTestNode(screen.id, { badgeNumber: 2 });
  await createTestSpec(node.id, { logic: { vi: 'User không thấy nút BR-2', en: 'User cannot see BR-2', ja: 'BR-99 と BR-2' } });
  return { screen, rule, node, actor: actorFor(user) };
}

describe('linkPlainRuleCodesCore', () => {
  beforeEach(resetUnitTestDb);

  it('links the matched code in every language, keeps unmatched, writes one revision', async () => {
    const { screen, rule, node, actor } = await setup();
    const r = await linkPlainRuleCodesCore(actor, node.id);
    expect(r.success).toBe(true);
    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    const logic = spec.logic as Record<string, string>;
    expect(logic.vi).toContain(`(spec:node/${rule.id})`);
    expect(logic.vi).toContain('Ẩn nút ·');
    expect(logic.vi).toContain('BR-2');
    expect(logic.en).toContain('Hide button ·');
    expect(logic.en).toContain(`(spec:node/${rule.id})`);
    expect(logic.ja).toContain('BR-99');
    // Unmatched code is left as typed, never wrapped in a link.
    expect(logic.ja).not.toMatch(/\[[^\]]*BR-99[^\]]*\]\(spec:/);
    // Exact label = what the mention picker inserts for this rule in this language.
    const prefix = `${screen.screenId} · BR-2`;
    for (const l of ['vi', 'en', 'ja']) {
      const label = formatRefTargetLabel({ prefix, name: rule.itemName as Record<string, string> }, l, ['vi', 'en', 'ja']);
      expect(logic[l]).toContain(`[@${label}](spec:node/${rule.id})`);
    }
    expect(logic.ja).toContain(`(spec:node/${rule.id})`);
    expect(await prisma.specRevision.count({ where: { nodeId: node.id } })).toBe(1);
  });

  it('never links a rule to itself: its own code is dropped, other rules still link', async () => {
    const { screen, rule, actor } = await setup();
    const other = await createTestNode(screen.id, { specScope: 'screen', ruleNumber: 3, badgeNumber: 3, itemName: loc('Khác') });
    await createTestSpec(rule.id, { logic: loc('BR-2 áp dụng cùng BR-3') });
    const saved = await saveSpecDetailCore(actor, rule.id, { spec: { required: true } });
    expect(saved.success).toBe(true);
    if (saved.success) expect(saved.data.plainRuleCodes.map((h) => h.code)).toEqual(['BR-3']);
    const r = await linkPlainRuleCodesCore(actor, rule.id);
    expect(r.success).toBe(true);
    const logic = (await prisma.spec.findUniqueOrThrow({ where: { nodeId: rule.id } })).logic as Record<string, string>;
    expect(logic.vi).toContain(`(spec:node/${other.id})`);
    expect(logic.vi).not.toContain(`(spec:node/${rule.id})`);
    expect(logic.vi.startsWith('BR-2 áp dụng')).toBe(true);
  });

  it('a rule whose only code is its own has nothing to link', async () => {
    const { rule, actor } = await setup();
    await createTestSpec(rule.id, { logic: loc('Quy tắc BR-2 này') });
    const r = await linkPlainRuleCodesCore(actor, rule.id);
    expect(r.success).toBe(false);
    const logic = (await prisma.spec.findUniqueOrThrow({ where: { nodeId: rule.id } })).logic as Record<string, string>;
    expect(logic.vi).toBe('Quy tắc BR-2 này');
    expect(await prisma.specRevision.count({ where: { nodeId: rule.id } })).toBe(0);
  });

  it('errors when nothing can be linked', async () => {
    const { node, actor } = await setup();
    await prisma.spec.update({ where: { nodeId: node.id }, data: { logic: loc('BR-99 only') } });
    const r = await linkPlainRuleCodesCore(actor, node.id);
    expect(r.success).toBe(false);
    expect(await prisma.specRevision.count({ where: { nodeId: node.id } })).toBe(0);
  });

  it('rejects an approved screen like saveSpecDetailCore', async () => {
    const { node, actor } = await setup('approved');
    const r = await linkPlainRuleCodesCore(actor, node.id);
    expect(r).toEqual({ success: false, error: 'This screen is approved -- reopen it to make changes.' });
    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect((spec.logic as Record<string, string>).vi).toBe('User không thấy nút BR-2');
  });

  it('saveSpecDetailCore reports hand-typed codes', async () => {
    const { rule, node, actor } = await setup();
    const r = await saveSpecDetailCore(actor, node.id, { spec: { logic: loc('xem BR-2 và BR-99') } });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.plainRuleCodes.map((h) => h.code).sort()).toEqual(['BR-2', 'BR-99']);
    expect(r.data.plainRuleCodes.find((h) => h.code === 'BR-2')?.match?.id).toBe(rule.id);
  });

  it('returns an error (not a throw) for a missing node', async () => {
    const { actor } = await setup();
    const r = await linkPlainRuleCodesCore(actor, 'does-not-exist');
    expect(r.success).toBe(false);
  });

  it('a SharedSpec-linked node reports no plain codes', async () => {
    const { node, actor } = await setup();
    const { projectId } = await prisma.screen.findFirstOrThrow({ where: { nodes: { some: { id: node.id } } } });
    const shared = await createTestSharedSpec(projectId, { logic: loc('xem BR-2') });
    const linked = await linkSpecToSharedCore(actor, node.id, shared.id);
    expect(linked.success).toBe(true);
    const r = await saveSpecDetailCore(actor, node.id, { spec: { required: true } });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.plainRuleCodes).toEqual([]);
  });

  describe('concurrent edit', () => {
    afterEach(() => vi.restoreAllMocks());

    // Someone saves the item between "convert" reading its logic and writing the rewrite: the
    // rewrite must not overwrite their text with one built from the old version.
    it('refuses to overwrite logic that changed after it was read', async () => {
      const { node, actor } = await setup();
      const original = prisma.node.findUnique.bind(prisma.node);
      let raced = false;
      vi.spyOn(prisma.node, 'findUnique').mockImplementation((async (args: { select?: { screen?: unknown } }) => {
        const row = await original(args as never);
        if (!raced && args?.select?.screen) {
          raced = true;
          await prisma.spec.update({ where: { nodeId: node.id }, data: { logic: loc('Sửa đồng thời BR-2') as unknown as object } });
        }
        return row;
      }) as never);
      const r = await linkPlainRuleCodesCore(actor, node.id);
      expect(raced).toBe(true);
      expect(r).toEqual({ success: false, error: expect.stringMatching(/changed while/i) });
      const logic = (await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } })).logic as Record<string, string>;
      expect(logic.vi).toBe('Sửa đồng thời BR-2');
      expect(await prisma.specRevision.count({ where: { nodeId: node.id } })).toBe(0);
    });
  });

  describe('advisory scan failure', () => {
    afterEach(() => vi.restoreAllMocks());

    it('never fails a committed save', async () => {
      const { node, actor } = await setup();
      const original = prisma.node.findMany.bind(prisma.node);
      vi.spyOn(prisma.node, 'findMany').mockImplementation(((args: { where?: { specScope?: string } }) => {
        if (args?.where?.specScope === 'screen') throw new Error('boom');
        return original(args as never);
      }) as never);
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const r = await saveSpecDetailCore(actor, node.id, { spec: { logic: loc('xem BR-2') } });
      expect(r.success).toBe(true);
      if (r.success) expect(r.data.plainRuleCodes).toEqual([]);
      const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
      expect((spec.logic as Record<string, string>).vi).toBe('xem BR-2');
    });
  });
});
