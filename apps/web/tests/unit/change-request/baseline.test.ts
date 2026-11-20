import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { captureBaseline, changedSinceBaseline, contentKeyFor } from '@/lib/change-request/baseline';
import {
  createTestFlow, createTestFlowStep, createTestNode, createTestProject, createTestScreen, createTestSharedSpec, loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('change request baselines', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('screen key ignores status but not item content', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });
    const node = await createTestNode(screen.id, { badgeNumber: 1 });
    const before = await contentKeyFor(prisma, 'screen', screen.id);
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'draft' } });
    expect(await contentKeyFor(prisma, 'screen', screen.id)).toBe(before);
    await prisma.node.update({ where: { id: node.id }, data: { itemName: loc('Changed') as unknown as object } });
    expect(await contentKeyFor(prisma, 'screen', screen.id)).not.toBe(before);
  });

  it('screen baseline pins a snapshot', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await createTestNode(screen.id, { badgeNumber: 1 });
    const b = await captureBaseline(prisma, 'screen', screen.id);
    if (b.kind !== 'screen') throw new Error('kind');
    const row = await prisma.screenSnapshot.findUniqueOrThrow({ where: { id: b.snapshotId } });
    expect(row.pinned).toBe(true);
  });

  it('flow key changes when steps are reordered', async () => {
    const project = await createTestProject();
    const s1 = await createTestScreen(project.id);
    const s2 = await createTestScreen(project.id);
    const flow = await createTestFlow(project.id);
    const a = await createTestFlowStep(flow.id, { order: 0, screenId: s1.id });
    const b = await createTestFlowStep(flow.id, { order: 1, screenId: s2.id });
    const before = await contentKeyFor(prisma, 'flow', flow.id);
    await prisma.flowStep.update({ where: { id: a.id }, data: { order: 1 } });
    await prisma.flowStep.update({ where: { id: b.id }, data: { order: 0 } });
    expect(await contentKeyFor(prisma, 'flow', flow.id)).not.toBe(before);
  });

  it('changedSinceBaseline is true when the baseline is missing', async () => {
    const project = await createTestProject();
    const spec = await createTestSharedSpec(project.id);
    expect(await changedSinceBaseline(prisma, { kind: 'shared_spec', targetId: spec.id, baseline: null })).toBe(true);
  });

  it('changedSinceBaseline is false after capture, true after a shared spec edit', async () => {
    const project = await createTestProject();
    const spec = await createTestSharedSpec(project.id);
    const baseline = await captureBaseline(prisma, 'shared_spec', spec.id);
    const member = { kind: 'shared_spec', targetId: spec.id, baseline };
    expect(await changedSinceBaseline(prisma, member)).toBe(false);
    await prisma.sharedSpec.update({ where: { id: spec.id }, data: { logic: loc('New') as unknown as object } });
    expect(await changedSinceBaseline(prisma, member)).toBe(true);
  });
});
