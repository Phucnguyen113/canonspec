import { beforeEach, describe, expect, it } from 'vitest';
import { prisma, withSharedSpecCoreBypass } from '@/lib/prisma';
import {
  claimMembers, everApproved, openMembershipFor, releaseMembers, resolveOpenChangeRequestId, resolveOpenChangeRequestIds,
} from '@/lib/change-request/members';
import { ChangeRequestConflictError } from '@/lib/change-request/errors';
import {
  createTestNode, createTestProject, createTestScreen, createTestSharedSpec, createTestUser,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup() {
  const user = await createTestUser();
  const project = await createTestProject();
  return { user, project };
}

async function createCr(projectId: string, userId: string, number: number, status = 'open') {
  return prisma.changeRequest.create({
    data: { projectId, number, title: `T${number}`, status, kind: 'explicit', createdById: userId },
  });
}

const opts = (actorId: string) => ({ actorId, via: 'ui' as const, pending: false });

describe('change request membership', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('claimMembers expands a shared spec to its approved consumer screens only', async () => {
    const { user, project } = await setup();
    const approved = await createTestScreen(project.id, { status: 'approved', name: 'Approved screen' });
    const draft = await createTestScreen(project.id, { status: 'draft', name: 'Draft screen' });
    const shared = await createTestSharedSpec(project.id);
    for (const s of [approved, draft]) {
      const node = await createTestNode(s.id, { badgeNumber: 1 });
      await withSharedSpecCoreBypass(() => prisma.spec.create({ data: { nodeId: node.id, logic: {}, sharedSpecId: shared.id } }));
    }
    const cr = await createCr(project.id, user.id, 1);
    const rows = await prisma.$transaction((tx) =>
      claimMembers(tx, cr.id, [{ kind: 'shared_spec', targetId: shared.id }], opts(user.id)),
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => `${r.kind}:${r.targetId}`).sort()).toEqual(
      [`shared_spec:${shared.id}`, `screen:${approved.id}`].sort(),
    );
    const stored = await prisma.changeRequestMember.findMany({ where: { changeRequestId: cr.id } });
    expect(stored.every((m) => m.openLockKey && m.baseline)).toBe(true);
  });

  it('claimMembers refuses targets held by another open CR and names them', async () => {
    const { user, project } = await setup();
    const screen = await createTestScreen(project.id, { name: 'Login' });
    const cr1 = await createCr(project.id, user.id, 1);
    const cr2 = await createCr(project.id, user.id, 2);
    await prisma.$transaction((tx) => claimMembers(tx, cr1.id, [{ kind: 'screen', targetId: screen.id }], opts(user.id)));
    const err = await prisma
      .$transaction((tx) => claimMembers(tx, cr2.id, [{ kind: 'screen', targetId: screen.id }], opts(user.id)))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ChangeRequestConflictError);
    expect(err.message).toContain('CR-1');
    expect(err.message).toContain('Login');
  });

  it('claimMembers concurrent claims: exactly one wins', async () => {
    const { user, project } = await setup();
    const screen = await createTestScreen(project.id);
    const cr1 = await createCr(project.id, user.id, 1);
    const cr2 = await createCr(project.id, user.id, 2);
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => claimMembers(tx, cr1.id, [{ kind: 'screen', targetId: screen.id }], opts(user.id))),
      prisma.$transaction((tx) => claimMembers(tx, cr2.id, [{ kind: 'screen', targetId: screen.id }], opts(user.id))),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ChangeRequestConflictError);
  });

  it('claimMembers concurrent claims over the same targets in opposite order: one wins, no deadlock', async () => {
    const { user, project } = await setup();
    const x = await createTestScreen(project.id, { name: 'X' });
    const y = await createTestScreen(project.id, { name: 'Y' });
    const cr1 = await createCr(project.id, user.id, 1);
    const cr2 = await createCr(project.id, user.id, 2);
    const tx = (id: string) => ({ kind: 'screen' as const, targetId: id });
    const results = await Promise.allSettled([
      prisma.$transaction((t) => claimMembers(t, cr1.id, [tx(x.id), tx(y.id)], opts(user.id))),
      prisma.$transaction((t) => claimMembers(t, cr2.id, [tx(y.id), tx(x.id)], opts(user.id))),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(rejected.reason).toBeInstanceOf(ChangeRequestConflictError);
  });

  it('claimMembers skips targets already in this CR', async () => {
    const { user, project } = await setup();
    const screen = await createTestScreen(project.id);
    const cr = await createCr(project.id, user.id, 1);
    await prisma.$transaction((tx) => claimMembers(tx, cr.id, [{ kind: 'screen', targetId: screen.id }], opts(user.id)));
    const again = await prisma.$transaction((tx) =>
      claimMembers(tx, cr.id, [{ kind: 'screen', targetId: screen.id }, { kind: 'screen', targetId: screen.id }], opts(user.id)),
    );
    expect(again).toEqual([]);
  });

  it('releaseMembers frees the lock so another CR can claim', async () => {
    const { user, project } = await setup();
    const screen = await createTestScreen(project.id);
    const cr1 = await createCr(project.id, user.id, 1);
    const cr2 = await createCr(project.id, user.id, 2);
    await prisma.$transaction((tx) => claimMembers(tx, cr1.id, [{ kind: 'screen', targetId: screen.id }], opts(user.id)));
    await prisma.$transaction((tx) => releaseMembers(tx, cr1.id));
    const rows = await prisma.$transaction((tx) =>
      claimMembers(tx, cr2.id, [{ kind: 'screen', targetId: screen.id }], opts(user.id)),
    );
    expect(rows).toHaveLength(1);
  });

  it('resolveOpenChangeRequestIds returns null for unclaimed ids', async () => {
    const { user, project } = await setup();
    const a = await createTestScreen(project.id);
    const b = await createTestScreen(project.id);
    const cr = await createCr(project.id, user.id, 1);
    await prisma.$transaction((tx) => claimMembers(tx, cr.id, [{ kind: 'screen', targetId: a.id }], opts(user.id)));
    const map = await resolveOpenChangeRequestIds(prisma, 'screen', [a.id, b.id]);
    expect(map.get(a.id)).toBe(cr.id);
    expect(map.get(b.id)).toBeNull();
    expect(await resolveOpenChangeRequestId(prisma, { kind: 'screen', targetId: b.id })).toBeNull();
    const m = await openMembershipFor(prisma, { kind: 'screen', targetId: a.id });
    expect(m).toEqual({ changeRequestId: cr.id, code: 'CR-1', status: 'open', memberCount: 1, transitionCount: 1 });
    expect(await openMembershipFor(prisma, { kind: 'screen', targetId: b.id })).toBeNull();
  });

  it('everApproved is true only when an approve event exists', async () => {
    const { user, project } = await setup();
    const screen = await createTestScreen(project.id);
    const target = { kind: 'screen' as const, targetId: screen.id };
    expect(await everApproved(prisma, target)).toBe(false);
    await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: user.id, action: 'submit' } });
    expect(await everApproved(prisma, target)).toBe(false);
    await prisma.reviewEvent.create({ data: { screenId: screen.id, actorId: user.id, action: 'approve' } });
    expect(await everApproved(prisma, target)).toBe(true);
    const shared = await createTestSharedSpec(project.id);
    expect(await everApproved(prisma, { kind: 'shared_spec', targetId: shared.id })).toBe(false);
  });

  it('isNew on an existing shared spec (with consumers, or older than the CR) is refused; a fresh unused one is accepted', async () => {
    const { user, project } = await setup();
    const old = await createTestSharedSpec(project.id, { name: 'Old rule' });
    const cr = await createCr(project.id, user.id, 1);
    const used = await createTestSharedSpec(project.id, { name: 'Used rule' });
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id, { badgeNumber: 1 });
    await withSharedSpecCoreBypass(() => prisma.spec.create({ data: { nodeId: node.id, logic: {}, sharedSpecId: used.id } }));
    const fresh = await createTestSharedSpec(project.id, { name: 'Fresh rule' });
    const claim = (id: string) =>
      prisma.$transaction((tx) => claimMembers(tx, cr.id, [{ kind: 'shared_spec', targetId: id, isNew: true }], opts(user.id)));
    await expect(claim(used.id)).rejects.toThrow(/Not new.*Used rule/);
    await expect(claim(old.id)).rejects.toThrow(/Not new.*Old rule/);
    expect(await claim(fresh.id)).toHaveLength(1);
  });

  it('a review-status target held by another CR reports the CR code, not "in review"', async () => {
    const { user, project } = await setup();
    const screen = await createTestScreen(project.id, { status: 'review', name: 'Held' });
    const cr1 = await createCr(project.id, user.id, 1);
    const cr2 = await createCr(project.id, user.id, 2);
    await prisma.changeRequestMember.create({
      data: {
        changeRequestId: cr1.id, kind: 'screen', targetId: screen.id, targetCode: 'S', targetName: 'Held',
        openLockKey: `screen:${screen.id}`, addedById: user.id, addedVia: 'ui',
      },
    });
    const err = await prisma
      .$transaction((tx) => claimMembers(tx, cr2.id, [{ kind: 'screen', targetId: screen.id }], opts(user.id)))
      .catch((e) => e);
    expect(err).toBeInstanceOf(ChangeRequestConflictError);
    expect(err.message).toMatch(/CR-1/);
  });
});
