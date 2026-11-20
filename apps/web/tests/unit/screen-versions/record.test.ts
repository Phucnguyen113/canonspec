import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import {
  VERSION_MERGE_MS,
  recordScreenStatusEventInTx,
  recordScreenVersionInTx,
  withScreenVersions,
  type VersionContext,
} from '@/lib/screen-versions/record';
import { createTestNode, createTestProject, createTestScreen, createTestSpec, createTestUser, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const T0 = new Date('2026-11-20T10:00:00.000Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

async function screenWithOneItem(logic = 'old logic') {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const node = await createTestNode(screen.id);
  await createTestSpec(node.id, { logic: loc(logic) });
  return { project, screen, node };
}

async function setLogic(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], nodeId: string, text: string) {
  await tx.spec.update({ where: { nodeId }, data: { logic: loc(text) as unknown as object } });
}

async function versions(screenId: string) {
  return prisma.screenVersion.findMany({ where: { screenId }, orderBy: { number: 'asc' } });
}

function logicOf(data: unknown): string {
  return (data as { items: Array<{ spec?: { logic?: { en?: string } } }> }).items[0]?.spec?.logic?.en ?? '';
}

async function write(screenId: string, nodeId: string, text: string, ctx: VersionContext) {
  await prisma.$transaction((tx) => withScreenVersions(tx, [screenId], ctx, () => setLogic(tx, nodeId, text)));
}

describe('screen versions record helper', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('baseline then change', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'newest first', { actorId: user.id, source: 'mcp', reason: 'QA: newest first', now: T0 });
    const rows = await versions(screen.id);
    expect(rows.map((r) => [r.number, r.source, r.reason])).toEqual([
      [1, 'baseline', 'baseline'],
      [2, 'mcp', 'QA: newest first'],
    ]);
    expect(logicOf(rows[0].data)).toBe('old logic');
    expect(logicOf(rows[1].data)).toBe('newest first');
    expect(rows[0].actorId).toBeNull();
    expect(rows[0].actorName).toBeNull();
    expect(rows[0].startedFromFingerprint).toBeNull();
    expect(rows[1].startedFromFingerprint).toBe(rows[0].fingerprint);
    expect(rows[1].fingerprint).not.toBe(rows[0].fingerprint);
    expect(rows[1].actorId).toBe(user.id);
    expect(rows[1].actorName).toBe('Test User');
    expect(rows[1].createdAt).toEqual(T0);
    expect(rows[1].updatedAt).toEqual(T0);
    // The baseline takes the write's injected time, so createdAt rises with number.
    expect(rows[0].createdAt).toEqual(T0);
    expect(rows[0].updatedAt).toEqual(T0);
    expect(rows[0].createdAt.getTime()).toBeLessThanOrEqual(rows[1].createdAt.getTime());
  });

  it('no content change -> no version', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    await prisma.$transaction((tx) =>
      withScreenVersions(tx, [screen.id], { actorId: user.id, source: 'web', now: T0 }, async () => {
        await tx.node.update({ where: { id: node.id }, data: { bbox: { x: 1, y: 2, w: 3, h: 4 } } });
      }),
    );
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.source)).toEqual(['baseline']);
  });

  it('merge within 10 minutes', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'one', { actorId: user.id, source: 'web', now: at(0) });
    await write(screen.id, node.id, 'two', { actorId: user.id, source: 'web', now: at(3) });
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.number)).toEqual([1, 2]);
    expect(logicOf(rows[1].data)).toBe('two');
    expect(rows[1].createdAt).toEqual(at(0));
    expect(rows[1].updatedAt).toEqual(at(3));
    expect(rows[1].startedFromFingerprint).toBe(rows[0].fingerprint);
  });

  it('a write in the past still keeps the baseline first in time', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    const past = new Date('2020-01-01T00:00:00.000Z');
    await write(screen.id, node.id, 'one', { actorId: user.id, source: 'web', now: past });
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.createdAt)).toEqual([past, past]);
  });

  it('an edit undone within the merge window leaves no version', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'changed', { actorId: user.id, source: 'web', now: at(0) });
    expect((await versions(screen.id)).map((r) => r.number)).toEqual([1, 2]);
    let undone: unknown = 'unset';
    await prisma.$transaction(async (tx) => {
      await setLogic(tx, node.id, 'old logic');
      undone = await recordScreenVersionInTx(tx, screen.id, { actorId: user.id, source: 'web', now: at(2) });
    });
    expect(undone).toBeNull();
    expect((await versions(screen.id)).map((r) => r.source)).toEqual(['baseline']);
    await write(screen.id, node.id, 'again', { actorId: user.id, source: 'web', now: at(3) });
    const rows = await versions(screen.id);
    // Number 2 was handed out (a reader may hold it), so the next version is 3, never a new 2.
    expect(rows.map((r) => [r.number, r.source])).toEqual([
      [1, 'baseline'],
      [3, 'web'],
    ]);
    expect(logicOf(rows[1].data)).toBe('again');
    expect(rows[1].createdAt).toEqual(at(3));
  });

  it('an undo after the version was closed is a new version', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'changed', { actorId: user.id, source: 'web', now: at(0) });
    await prisma.$transaction((tx) => recordScreenStatusEventInTx(tx, screen.id, { kind: 'submitted', actorId: user.id, now: at(1) }));
    await write(screen.id, node.id, 'old logic', { actorId: user.id, source: 'web', now: at(2) });
    expect((await versions(screen.id)).map((r) => r.number)).toEqual([1, 2, 3]);
  });

  it('no merge after 10 minutes', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    expect(VERSION_MERGE_MS).toBe(600_000);
    await write(screen.id, node.id, 'one', { actorId: user.id, source: 'web', now: at(0) });
    await write(screen.id, node.id, 'two', { actorId: user.id, source: 'web', now: at(11) });
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.number)).toEqual([1, 2, 3]);
    expect(rows[2].startedFromFingerprint).toBe(rows[1].fingerprint);
  });

  it('different source never merges', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'one', { actorId: user.id, source: 'mcp', now: at(0) });
    await write(screen.id, node.id, 'two', { actorId: user.id, source: 'web', now: at(1) });
    const rows = await versions(screen.id);
    expect(rows.map((r) => [r.number, r.source])).toEqual([
      [1, 'baseline'],
      [2, 'mcp'],
      [3, 'web'],
    ]);
  });

  it('different actor never merges', async () => {
    const a = await createTestUser({ name: 'A' });
    const b = await createTestUser({ name: 'B' });
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'one', { actorId: a.id, source: 'web', now: at(0) });
    await write(screen.id, node.id, 'two', { actorId: b.id, source: 'web', now: at(1) });
    const rows = await versions(screen.id);
    expect(rows.map((r) => [r.number, r.actorName])).toEqual([
      [1, null],
      [2, 'A'],
      [3, 'B'],
    ]);
  });

  it('new reason starts a version; same or no reason merges', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'one', { actorId: user.id, source: 'mcp', reason: 'A', now: at(0) });
    await write(screen.id, node.id, 'two', { actorId: user.id, source: 'mcp', reason: 'A', now: at(1) });
    await write(screen.id, node.id, 'three', { actorId: user.id, source: 'mcp', reason: null, now: at(2) });
    await write(screen.id, node.id, 'four', { actorId: user.id, source: 'mcp', reason: 'B', now: at(3) });
    const rows = await versions(screen.id);
    expect(rows.map((r) => [r.number, r.reason])).toEqual([
      [1, 'baseline'],
      [2, 'A'],
      [3, 'B'],
    ]);
    expect(logicOf(rows[1].data)).toBe('three');
    expect(logicOf(rows[2].data)).toBe('four');
    expect(rows[2].startedFromFingerprint).toBe(rows[1].fingerprint);
  });

  it('status event closes the version', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'one', { actorId: user.id, source: 'web', now: at(0) });
    await prisma.$transaction((tx) =>
      recordScreenStatusEventInTx(tx, screen.id, { kind: 'approved', actorId: user.id, note: 'ok', now: at(0.5) }),
    );
    await write(screen.id, node.id, 'two', { actorId: user.id, source: 'web', now: at(1) });
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.number)).toEqual([1, 2, 3]);
    const events = rows[1].events as Array<Record<string, unknown>>;
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ kind: 'approved', at: at(0.5).toISOString(), actorId: user.id, actorName: 'Test User', note: 'ok' });
    expect(rows[1].closedAt).toEqual(at(0.5));
    expect(rows[2].closedAt).toBeNull();
  });

  it('a second status event keeps the first closedAt', async () => {
    const user = await createTestUser();
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'one', { actorId: user.id, source: 'web', now: at(0) });
    await prisma.$transaction((tx) => recordScreenStatusEventInTx(tx, screen.id, { kind: 'submitted', actorId: user.id, now: at(1) }));
    await prisma.$transaction((tx) => recordScreenStatusEventInTx(tx, screen.id, { kind: 'rejected', actorId: null, now: at(2) }));
    const rows = await versions(screen.id);
    const events = rows[1].events as Array<Record<string, unknown>>;
    expect(events.map((e) => e.kind)).toEqual(['submitted', 'rejected']);
    expect(events[1]).toEqual({ kind: 'rejected', at: at(2).toISOString(), actorId: null, actorName: null });
    expect(rows[1].closedAt).toEqual(at(1));
  });

  it('status event on a screen with no versions', async () => {
    const user = await createTestUser();
    const { screen } = await screenWithOneItem();
    await prisma.$transaction((tx) => recordScreenStatusEventInTx(tx, screen.id, { kind: 'submitted', actorId: user.id, now: T0 }));
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.source)).toEqual(['baseline']);
    expect((rows[0].events as Array<{ kind: string }>).map((e) => e.kind)).toEqual(['submitted']);
    expect(rows[0].closedAt).toEqual(T0);
    expect(rows[0].createdAt).toEqual(T0);
    expect(rows[0].createdAt.getTime()).toBeLessThanOrEqual(rows[0].closedAt!.getTime());
  });

  it('screen created in the transaction', async () => {
    const user = await createTestUser();
    const project = await createTestProject();
    const result = await prisma.$transaction(async (tx) => {
      const created = await tx.screen.create({ data: { projectId: project.id, screenId: 'SCR-NEW', name: 'New', status: 'draft' } });
      return { id: created.id, recorded: await recordScreenVersionInTx(tx, created.id, { actorId: user.id, source: 'mcp', now: T0 }) };
    });
    expect(result.recorded).toEqual({ number: 1, merged: false });
    const rows = await versions(result.id);
    expect(rows.map((r) => [r.number, r.source, r.actorId, r.startedFromFingerprint])).toEqual([[1, 'mcp', user.id, null]]);
  });

  it('unknown screen is a no-op', async () => {
    await prisma.$transaction(async (tx) => {
      expect(await recordScreenVersionInTx(tx, 'missing', { actorId: null, source: 'web' })).toBeNull();
      await recordScreenStatusEventInTx(tx, 'missing', { kind: 'approved', actorId: null });
    });
    expect(await prisma.screenVersion.count()).toBe(0);
  });

  it('concurrent first writes', async () => {
    const a = await createTestUser({ name: 'A' });
    const b = await createTestUser({ name: 'B' });
    const { screen, node } = await screenWithOneItem();
    await Promise.all([
      write(screen.id, node.id, 'from a', { actorId: a.id, source: 'web', now: at(0) }),
      write(screen.id, node.id, 'from b', { actorId: b.id, source: 'web', now: at(0) }),
    ]);
    const rows = await versions(screen.id);
    expect(rows.map((r) => r.number)).toEqual([1, 2, 3]);
    expect(rows.filter((r) => r.source === 'baseline')).toHaveLength(1);
    expect(rows[0].source).toBe('baseline');
    expect(logicOf(rows[0].data)).toBe('old logic');
    expect(rows[2].startedFromFingerprint).toBe(rows[1].fingerprint);
  });

  it('actorName survives the user', async () => {
    const user = await createTestUser({ githubLogin: 'octo' });
    await prisma.user.update({ where: { id: user.id }, data: { name: null } });
    const { screen, node } = await screenWithOneItem();
    await write(screen.id, node.id, 'one', { actorId: user.id, source: 'web', now: T0 });
    await prisma.projectMemberGrant.deleteMany({ where: { userId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
    const rows = await versions(screen.id);
    expect(rows[1].actorId).toBe(user.id);
    expect(rows[1].actorName).toBe('octo');
  });

  it('withScreenVersions de-duplicates and gives each screen its own context', async () => {
    const user = await createTestUser();
    const first = await screenWithOneItem();
    const second = await screenWithOneItem();
    await prisma.$transaction((tx) =>
      withScreenVersions(
        tx,
        [second.screen.id, first.screen.id, second.screen.id],
        (id) => ({ actorId: user.id, source: id === first.screen.id ? 'web' : 'shared', now: T0 }),
        async () => {
          await setLogic(tx, first.node.id, 'first new');
          await setLogic(tx, second.node.id, 'second new');
        },
      ),
    );
    expect((await versions(first.screen.id)).map((r) => [r.number, r.source])).toEqual([
      [1, 'baseline'],
      [2, 'web'],
    ]);
    expect((await versions(second.screen.id)).map((r) => [r.number, r.source])).toEqual([
      [1, 'baseline'],
      [2, 'shared'],
    ]);
  });

  it('reason longer than 500 characters is refused', async () => {
    const { screen, node } = await screenWithOneItem();
    await expect(write(screen.id, node.id, 'x', { actorId: null, source: 'mcp', reason: 'r'.repeat(501) })).rejects.toThrow(
      'reason must be at most 500 characters',
    );
    await expect(
      prisma.$transaction((tx) => recordScreenVersionInTx(tx, screen.id, { actorId: null, source: 'mcp', reason: 'r'.repeat(501) })),
    ).rejects.toThrow('reason must be at most 500 characters');
    expect(await prisma.screenVersion.count()).toBe(0);
    await write(screen.id, node.id, 'y', { actorId: null, source: 'mcp', reason: 'r'.repeat(500), now: T0 });
    expect((await versions(screen.id)).map((r) => r.reason)).toEqual(['baseline', 'r'.repeat(500)]);
  });
});
