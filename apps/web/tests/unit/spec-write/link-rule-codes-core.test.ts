import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { linkPlainRuleCodesCore } from '@/lib/spec-write/link-rule-codes-core';
import { actorFor, createTestNode, createTestProject, createTestScreen, createTestSpec, createTestUser, loc } from '../support/fixtures';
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
    const { rule, node, actor } = await setup();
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
    expect(logic.ja).toContain(`(spec:node/${rule.id})`);
    expect(await prisma.specRevision.count({ where: { nodeId: node.id } })).toBe(1);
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
});
