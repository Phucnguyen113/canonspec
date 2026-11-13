import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { createSpecItemCore } from '@/lib/spec-write/spec-items-core';
import { linkSpecToSharedCore, updateSharedSpecCore } from '@/lib/spec-write/shared-spec-core';
import { SPEC_CONFLICT } from '@/lib/spec-write/errors';
import { importParsedItems } from '@/lib/excel/import';
import type { ParseResult } from '@screen-spec/shared';
import { actorFor, createTestNode, createTestProject, createTestScreen, createTestSharedSpec, createTestSpec, createTestUser, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup() {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const node = await createTestNode(screen.id, { itemName: loc('Foo') });
  await createTestSpec(node.id, { required: false, logic: loc('old') });
  return { user, project, screen, node, actor: actorFor(user) };
}
const version = async (id: string) => (await prisma.node.findUniqueOrThrow({ where: { id } })).contentVersion;

describe('Node.contentVersion', () => {
  beforeEach(resetUnitTestDb);

  it('saveSpecDetailCore bumps 0 -> 1 -> 2', async () => {
    const { node, actor } = await setup();
    expect(await version(node.id)).toBe(0);
    await saveSpecDetailCore(actor, node.id, { spec: { logic: loc('a') } });
    expect(await version(node.id)).toBe(1);
    const r = await saveSpecDetailCore(actor, node.id, { itemName: loc('Bar') });
    expect(r.success && r.data.node.contentVersion).toBe(2);
    expect(await version(node.id)).toBe(2);
  });

  it('a status-only save does not bump', async () => {
    const { node, actor } = await setup();
    await saveSpecDetailCore(actor, node.id, { status: 'review' });
    expect(await version(node.id)).toBe(0);
  });

  it('a stale expectedContentVersion is SPEC_CONFLICT: nothing written, no revision', async () => {
    const { node, actor } = await setup();
    await saveSpecDetailCore(actor, node.id, { spec: { logic: loc('a') } });
    const revisionsBefore = await prisma.specRevision.count({ where: { nodeId: node.id } });

    const r = await saveSpecDetailCore(actor, node.id, { spec: { logic: loc('stale') } }, { expectedContentVersion: 0 });
    expect(r).toEqual({ success: false, error: SPEC_CONFLICT });
    expect(await version(node.id)).toBe(1);
    const spec = await prisma.spec.findUniqueOrThrow({ where: { nodeId: node.id } });
    expect((spec.logic as { vi: string }).vi).toBe('a');
    expect(await prisma.specRevision.count({ where: { nodeId: node.id } })).toBe(revisionsBefore);
  });

  it('a matching expectedContentVersion writes; omitting it writes too (MCP)', async () => {
    const { node, actor } = await setup();
    expect((await saveSpecDetailCore(actor, node.id, { spec: { logic: loc('a') } }, { expectedContentVersion: 0 })).success).toBe(true);
    expect((await saveSpecDetailCore(actor, node.id, { spec: { logic: loc('b') } })).success).toBe(true);
    expect(await version(node.id)).toBe(2);
  });

  it('createSpecItemCore starts at 0', async () => {
    const { screen, actor } = await setup();
    const r = await createSpecItemCore(actor, screen.id, { itemName: loc('New'), itemType: 'Text' } as never);
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(await version((r.data as { node: { id: string } }).node.id)).toBe(0);
  });

  it('updating a shared spec bumps every consumer', async () => {
    const { project, screen, actor } = await setup();
    const a = await createTestNode(screen.id);
    const b = await createTestNode(screen.id);
    const other = await createTestNode(screen.id);
    const shared = await createTestSharedSpec(project.id, { logic: loc('s') });
    await linkSpecToSharedCore(actor, a.id, shared.id);
    await linkSpecToSharedCore(actor, b.id, shared.id);
    const afterLink = await version(a.id);
    const r = await updateSharedSpecCore(actor, shared.id, { logic: loc('s2') });
    expect(r.success).toBe(true);
    expect(await version(a.id)).toBe(afterLink + 1);
    expect(await version(b.id)).toBe(afterLink + 1);
    expect(await version(other.id)).toBe(0);
  });

  it('linking a node to a shared spec bumps it (its logic changes)', async () => {
    const { project, node, actor } = await setup();
    const shared = await createTestSharedSpec(project.id, { logic: loc('s') });
    await linkSpecToSharedCore(actor, node.id, shared.id);
    expect(await version(node.id)).toBe(1);
  });

  it('Excel re-import bumps an updated item', async () => {
    const { user, screen, node } = await setup();
    const parse: ParseResult = {
      sections: [],
      warnings: [],
      items: [
        { sectionCode: null, itemName: { vi: 'Foo', en: 'Foo', ja: 'Foo' }, itemType: 'Text', required: true, min: '1', max: '9', default: 'd', formatPlaceholder: 'p', logic: { vi: 'x', ja: 'x' } },
      ],
    };
    await importParsedItems(screen.id, null, parse, user.id);
    expect(await version(node.id)).toBe(1);
  });
});
