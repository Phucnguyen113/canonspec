import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { buildAgentSpecInput, screenFingerprint } from '@/lib/agent-spec/build-input';
import {
  SNAPSHOT_KEEP,
  findScreenSnapshot,
  recordScreenSnapshot,
  snapshotContentOf,
} from '@/lib/agent-spec/snapshots';
import { createSectionCore } from '@/lib/spec-write/sections-core';
import { createScreenCore } from '@/lib/spec-write/screens-core';
import { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser, loc } from '../support/fixtures';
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

  it('recording an approved-status input pins it', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });
    await createTestNode(screen.id, { badgeNumber: 1 });
    const input = await inputFor(screen.id);
    await recordScreenSnapshot(prisma, input);
    const rows = await prisma.screenSnapshot.findMany({ where: { screenId: screen.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].pinned).toBe(true);
  });

  it('re-pinning an older fingerprint makes it the latest pinned', async () => {
    const screen = await screenWithItem('f1');
    const f1 = await inputFor(screen.id);
    await recordScreenSnapshot(prisma, f1, { pinned: true });
    await prisma.screen.update({ where: { id: screen.id }, data: { name: 'f2' } });
    const f2 = await inputFor(screen.id);
    await recordScreenSnapshot(prisma, f2, { pinned: true });
    expect((await findScreenSnapshot(prisma, screen.id, { latestPinned: true }))?.fingerprint).toBe(f2.contentFingerprint);
    await recordScreenSnapshot(prisma, f1, { pinned: true });
    expect((await findScreenSnapshot(prisma, screen.id, { latestPinned: true }))?.fingerprint).toBe(f1.contentFingerprint);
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

describe('snapshots recorded on write paths', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('gated write records the post-write fingerprint', async () => {
    const actor = actorFor(await createTestUser({ role: 'editor' }));
    const screen = await screenWithItem();
    const before = await screenFingerprint(screen.id);
    const result = await createSectionCore(actor, screen.id, { code: 'S9', name: loc('X') }, { expectedFingerprint: before! });
    if (!result.success) throw new Error(result.error);
    const fingerprints = (await prisma.screenSnapshot.findMany({ where: { screenId: screen.id } })).map((r) => r.fingerprint);
    expect(result.data.newFingerprint).toBeDefined();
    expect(fingerprints).toContain(result.data.newFingerprint);
    expect(fingerprints).not.toContain(before);
  });

  it('UI write (no expectedFingerprint) records nothing', async () => {
    const actor = actorFor(await createTestUser({ role: 'editor' }));
    const screen = await screenWithItem();
    const result = await createSectionCore(actor, screen.id, { code: 'S9', name: loc('X') });
    expect(result.success).toBe(true);
    expect(await prisma.screenSnapshot.count()).toBe(0);
  });

  it('createScreenCore records the new screen', async () => {
    const actor = actorFor(await createTestUser({ role: 'editor' }));
    const project = await createTestProject();
    const result = await createScreenCore(actor, { projectId: project.id, screenCode: 'NEW-1', name: 'New' });
    if (!result.success) throw new Error(result.error);
    const rows = await prisma.screenSnapshot.findMany({ where: { screenId: result.data.screenDbId } });
    expect(rows.map((r) => r.fingerprint)).toEqual([result.data.newFingerprint]);
  });
});
