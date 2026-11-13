import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { buildAgentSpecInput } from '@/lib/agent-spec/build-input';
import {
  SNAPSHOT_KEEP,
  findScreenSnapshot,
  recordScreenSnapshot,
  snapshotContentOf,
} from '@/lib/agent-spec/snapshots';
import { createTestNode, createTestProject, createTestScreen } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function screenWithItem(name = 'Test Screen') {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { name });
  await createTestNode(screen.id, { badgeNumber: 1 });
  return screen;
}

async function inputFor(screenId: string) {
  const input = await buildAgentSpecInput(screenId, prisma);
  if (!input) throw new Error('screen missing');
  return input;
}

describe('screen snapshots', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('records once per fingerprint', async () => {
    const screen = await screenWithItem();
    const input = await inputFor(screen.id);
    await recordScreenSnapshot(prisma, input);
    await recordScreenSnapshot(prisma, input);
    const rows = await prisma.screenSnapshot.findMany({ where: { screenId: screen.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].pinned).toBe(false);
  });

  it('pinned upgrades an existing row', async () => {
    const screen = await screenWithItem();
    const input = await inputFor(screen.id);
    await recordScreenSnapshot(prisma, input);
    await recordScreenSnapshot(prisma, input, { pinned: true });
    const rows = await prisma.screenSnapshot.findMany({ where: { screenId: screen.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].pinned).toBe(true);
  });

  it('prunes unpinned beyond 30, keeps pinned', async () => {
    const screen = await screenWithItem('pinned');
    await recordScreenSnapshot(prisma, await inputFor(screen.id), { pinned: true });
    const fingerprints: string[] = [];
    for (let i = 0; i < SNAPSHOT_KEEP + 1; i++) {
      await prisma.screen.update({ where: { id: screen.id }, data: { name: `v${i}` } });
      const input = await inputFor(screen.id);
      fingerprints.push(input.contentFingerprint);
      await recordScreenSnapshot(prisma, input);
    }
    const rows = await prisma.screenSnapshot.findMany({ where: { screenId: screen.id } });
    expect(rows.filter((r) => r.pinned)).toHaveLength(1);
    const unpinned = rows.filter((r) => !r.pinned);
    expect(unpinned).toHaveLength(SNAPSHOT_KEEP);
    expect(unpinned.map((r) => r.fingerprint)).not.toContain(fingerprints[0]);
    expect(unpinned.map((r) => r.fingerprint)).toContain(fingerprints[SNAPSHOT_KEEP]);
  });

  it('roundtrip', async () => {
    const screen = await screenWithItem();
    const input = await inputFor(screen.id);
    await recordScreenSnapshot(prisma, input);
    const found = await findScreenSnapshot(prisma, screen.id, { fingerprint: input.contentFingerprint });
    expect(found).not.toBeNull();
    expect(found!.fingerprint).toBe(input.contentFingerprint);
    expect(found!.data).toEqual(snapshotContentOf(input));
    expect(found!.data).not.toHaveProperty('generatedAt');
    expect(found!.data).not.toHaveProperty('contentFingerprint');
  });

  it('scoped by screen', async () => {
    const a = await screenWithItem();
    const b = await screenWithItem();
    const input = await inputFor(a.id);
    await recordScreenSnapshot(prisma, input);
    expect(await findScreenSnapshot(prisma, b.id, { fingerprint: input.contentFingerprint })).toBeNull();
  });

  it('latestPinned returns the newer pinned snapshot, or null without any', async () => {
    const screen = await screenWithItem('one');
    await recordScreenSnapshot(prisma, await inputFor(screen.id));
    expect(await findScreenSnapshot(prisma, screen.id, { latestPinned: true })).toBeNull();

    await recordScreenSnapshot(prisma, await inputFor(screen.id), { pinned: true });
    await prisma.screen.update({ where: { id: screen.id }, data: { name: 'two' } });
    const second = await inputFor(screen.id);
    await recordScreenSnapshot(prisma, second, { pinned: true });
    const found = await findScreenSnapshot(prisma, screen.id, { latestPinned: true });
    expect(found?.fingerprint).toBe(second.contentFingerprint);
    expect(found?.pinned).toBe(true);
  });

  it('cascades on screen delete', async () => {
    const screen = await screenWithItem();
    await recordScreenSnapshot(prisma, await inputFor(screen.id));
    await prisma.screen.delete({ where: { id: screen.id } });
    expect(await prisma.screenSnapshot.count()).toBe(0);
  });
});
