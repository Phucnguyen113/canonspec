// Screen versions carry the Change Request that produced them (CR plan 2, task 1).
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { approveChangeRequestScopeCore, createChangeRequestCore } from '@/lib/change-request/core';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { listScreenVersions } from '@/lib/screen-versions/read';
import { withScreenVersions, type VersionContext } from '@/lib/screen-versions/record';
import { actorFor, createTestUser, loc, screenWith } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

type Admin = ReturnType<typeof actorFor>;
let admin: Admin;
beforeEach(async () => {
  await resetUnitTestDb();
  admin = actorFor(await createTestUser({ role: 'admin' }));
});

async function edit(screenId: string, text: string, ctx?: Partial<VersionContext>) {
  const node = await prisma.node.findFirstOrThrow({ where: { screenId } });
  const full: VersionContext = { actorId: admin.id, source: 'web', now: new Date(), ...ctx };
  await prisma.$transaction((tx) =>
    withScreenVersions(tx, [screenId], full, () =>
      tx.spec.upsert({
        where: { nodeId: node.id },
        update: { logic: loc(text) as unknown as object },
        create: { nodeId: node.id, logic: loc(text) as unknown as object },
      }),
    ),
  );
}

const versionRows = (screenId: string) => prisma.screenVersion.findMany({ where: { screenId }, orderBy: { number: 'asc' } });
const transition = (screenId: string, action: 'submit' | 'approve' | 'reopen', reason?: string) =>
  transitionScreenStatusCore(admin, screenId, action, reason);

async function approved() {
  const screen = await screenWith([{ written: true, confirmed: true }]);
  await transition(screen.id, 'submit');
  await transition(screen.id, 'approve');
  return screen;
}

describe('screen versions and change requests', () => {
  it('version written inside an open CR carries its id', async () => {
    const screen = await approved();
    expect(await transition(screen.id, 'reopen', 'why')).toMatchObject({ success: true });
    const cr = await prisma.changeRequest.findFirstOrThrow({ where: { projectId: screen.projectId } });
    await edit(screen.id, 'edited in CR', { reason: 'r1' });
    const rows = await versionRows(screen.id);
    const last = rows[rows.length - 1];
    expect(last.source).toBe('web');
    expect(last.changeRequestId).toBe(cr.id);
  });

  it('baseline version carries null', async () => {
    const screen = await approved();
    await transition(screen.id, 'reopen', 'why');
    await edit(screen.id, 'edited in CR');
    const rows = await versionRows(screen.id);
    expect(rows[0].source).toBe('baseline');
    expect(rows[0].changeRequestId).toBeNull();
  });

  it('a version written with no open CR carries null', async () => {
    const screen = await screenWith([{ written: true, confirmed: true }]);
    await edit(screen.id, 'draft edit');
    const rows = await versionRows(screen.id);
    expect(rows.length).toBeGreaterThan(1);
    expect(rows.every((r) => r.changeRequestId === null)).toBe(true);
  });

  it('a write folding into an existing version leaves its changeRequestId as is', async () => {
    const screen = await approved();
    await transition(screen.id, 'reopen', 'why');
    const cr = await prisma.changeRequest.findFirstOrThrow({ where: { projectId: screen.projectId } });
    await edit(screen.id, 'first');
    await edit(screen.id, 'second');
    const rows = await versionRows(screen.id);
    expect(rows[rows.length - 1].changeRequestId).toBe(cr.id);
    expect(rows.filter((r) => r.changeRequestId === cr.id)).toHaveLength(1);
  });

  it('edits across reopen -> approve -> reopen give versions with two different CR codes in listScreenVersions', async () => {
    const screen = await approved();
    await transition(screen.id, 'reopen', 'first reason');
    await edit(screen.id, 'one');
    await transition(screen.id, 'submit');
    await transition(screen.id, 'approve');
    await transition(screen.id, 'reopen', 'second reason');
    await edit(screen.id, 'two');
    const { versions } = await listScreenVersions(screen.id);
    const codes = versions.map((v) => v.changeRequestCode);
    expect(codes).toContain('CR-1');
    expect(codes).toContain('CR-2');
    expect(versions[0].changeRequestCode).toBe('CR-2');
    expect(versions[versions.length - 1].changeRequestCode).toBeUndefined();
  });

  it('a screen joining a CR without a status event starts a new version instead of folding into the null one', async () => {
    const screen = await screenWith([{ written: true, confirmed: true }]);
    await edit(screen.id, 'before CR');
    const a = (await versionRows(screen.id)).at(-1)!;
    expect(a.changeRequestId).toBeNull();
    const cr = await createChangeRequestCore(admin, { projectId: screen.projectId, title: 'Draft joins', reason: 'why', members: [{ kind: 'screen', targetId: screen.id }] }, { via: 'ui' });
    expect(cr.success).toBe(true);
    const crId = (cr as unknown as { data: { id: string } }).data.id;
    expect(await approveChangeRequestScopeCore(admin, crId, 'go', { via: 'ui' })).toMatchObject({ success: true });
    await edit(screen.id, 'inside CR');
    const rows = await versionRows(screen.id);
    const b = rows.at(-1)!;
    expect(b.number).toBe(a.number + 1);
    expect(b.changeRequestId).toBe(crId);
    const aAfter = rows.find((r) => r.id === a.id)!;
    expect(aAfter.changeRequestId).toBeNull();
    expect(aAfter.fingerprint).toBe(a.fingerprint);
    expect((await listScreenVersions(screen.id)).versions[0].changeRequestCode).toBe('CR-1');
  });
});
