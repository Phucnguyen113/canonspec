// Shared spec edits follow the consumers' change request (CR design §7.5): the fan-out history
// rows carry the CR id, the shared spec joins as a member, and conflicting CRs refuse the edit.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma, withSharedSpecCoreBypass } from '@/lib/prisma';
import { claimMembers } from '@/lib/change-request/members';
import { linkManyToSharedCore, updateSharedSpecCore } from '@/lib/spec-write/shared-spec-core';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import {
  actorFor, createTestNode, createTestProject, createTestScreen, createTestSharedSpec, createTestUser, loc, screenWith,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

beforeEach(resetUnitTestDb);

async function setup() {
  const user = await createTestUser({ role: 'admin' });
  const project = await createTestProject();
  const shared = await createTestSharedSpec(project.id, { logic: loc('A') });
  return { user, project, shared, actor: actorFor(user) };
}

async function consumer(projectId: string, sharedId: string) {
  const screen = await createTestScreen(projectId);
  const node = await createTestNode(screen.id);
  await withSharedSpecCoreBypass(() => prisma.spec.create({ data: { nodeId: node.id, logic: loc('A') as object, sharedSpecId: sharedId } }));
  return { screen, node };
}

let n = 0;
async function openCr(projectId: string, userId: string, targets: { kind: 'screen' | 'shared_spec'; targetId: string }[]) {
  const cr = await prisma.changeRequest.create({
    data: { projectId, number: ++n + 100, title: 'CR', status: 'open', kind: 'explicit', createdById: userId },
  });
  await prisma.$transaction((tx) => claimMembers(tx, cr.id, targets, { actorId: userId, via: 'ui', pending: false }));
  return cr;
}

describe('shared spec edit and change requests', () => {
  it('consumers in one open CR: edit succeeds, shared spec joins, fan-out stamped', async () => {
    const { user, project, shared, actor } = await setup();
    const a = await consumer(project.id, shared.id);
    const b = await consumer(project.id, shared.id);
    const cr = await openCr(project.id, user.id, [{ kind: 'screen', targetId: a.screen.id }, { kind: 'screen', targetId: b.screen.id }]);
    expect((await updateSharedSpecCore(actor, shared.id, { logic: loc('B') })).success).toBe(true);
    const member = await prisma.changeRequestMember.findFirstOrThrow({ where: { kind: 'shared_spec', targetId: shared.id } });
    expect(member).toMatchObject({ changeRequestId: cr.id, pending: false, openLockKey: `shared_spec:${shared.id}` });
    for (const node of [a.node, b.node]) {
      const rev = await prisma.specRevision.findFirstOrThrow({ where: { nodeId: node.id }, orderBy: { createdAt: 'desc' } });
      expect(rev.changeRequestId).toBe(cr.id);
    }
    // A second edit while already a member still works.
    expect((await updateSharedSpecCore(actor, shared.id, { logic: loc('C') })).success).toBe(true);
  });

  it('consumers split across two CRs: refused naming both codes, no revisions written', async () => {
    const { user, project, shared, actor } = await setup();
    const a = await consumer(project.id, shared.id);
    const b = await consumer(project.id, shared.id);
    const cr1 = await openCr(project.id, user.id, [{ kind: 'screen', targetId: a.screen.id }]);
    const cr2 = await openCr(project.id, user.id, [{ kind: 'screen', targetId: b.screen.id }]);
    const before = await prisma.specRevision.count();
    const res = await updateSharedSpecCore(actor, shared.id, { logic: loc('B') });
    expect(res.success).toBe(false);
    const msg = res.success ? '' : res.error;
    expect(msg).toContain(`CR-${cr1.number}`);
    expect(msg).toContain(`CR-${cr2.number}`);
    expect(await prisma.specRevision.count()).toBe(before);
    expect(await prisma.changeRequestMember.count({ where: { kind: 'shared_spec' } })).toBe(0);
  });

  it('shared spec held by another CR: refused; name-only patch still succeeds', async () => {
    const { user, project, shared, actor } = await setup();
    const a = await consumer(project.id, shared.id);
    await openCr(project.id, user.id, [{ kind: 'screen', targetId: a.screen.id }]);
    const other = await openCr(project.id, user.id, [{ kind: 'shared_spec', targetId: shared.id }]);
    const before = await prisma.specRevision.count();
    const res = await updateSharedSpecCore(actor, shared.id, { logic: loc('B') });
    expect(res.success).toBe(false);
    expect(res.success ? '' : res.error).toContain(`CR-${other.number}`);
    expect(await prisma.specRevision.count()).toBe(before);
    expect((await updateSharedSpecCore(actor, shared.id, { name: 'Renamed' })).success).toBe(true);
  });

  it('name-only patch succeeds with consumers split across CRs', async () => {
    const { user, project, shared, actor } = await setup();
    const a = await consumer(project.id, shared.id);
    const b = await consumer(project.id, shared.id);
    await openCr(project.id, user.id, [{ kind: 'screen', targetId: a.screen.id }]);
    await openCr(project.id, user.id, [{ kind: 'screen', targetId: b.screen.id }]);
    expect((await updateSharedSpecCore(actor, shared.id, { name: 'Renamed' })).success).toBe(true);
    expect(await prisma.changeRequestMember.count({ where: { kind: 'shared_spec' } })).toBe(0);
  });

  it('no consumer in a CR: unchanged behaviour, no member', async () => {
    const { project, shared, actor } = await setup();
    const a = await consumer(project.id, shared.id);
    expect((await updateSharedSpecCore(actor, shared.id, { logic: loc('B') })).success).toBe(true);
    expect((await prisma.specRevision.findFirstOrThrow({ where: { nodeId: a.node.id } })).changeRequestId).toBeNull();
    expect(await prisma.changeRequestMember.count()).toBe(0);
  });

  it('auto-join records a members_added event marked auto', async () => {
    const { user, project, shared, actor } = await setup();
    const a = await consumer(project.id, shared.id);
    const cr = await openCr(project.id, user.id, [{ kind: 'screen', targetId: a.screen.id }]);
    expect((await updateSharedSpecCore(actor, shared.id, { logic: loc('B') })).success).toBe(true);
    const member = await prisma.changeRequestMember.findFirstOrThrow({ where: { kind: 'shared_spec', targetId: shared.id } });
    const events = await prisma.changeRequestEvent.findMany({ where: { changeRequestId: cr.id } });
    expect(events.map((e) => [e.action, e.data])).toEqual([
      ['members_added', { auto: true, members: [{ id: member.id, kind: 'shared_spec', targetId: shared.id, pending: false }] }],
    ]);
  });

  it('auto-join into a CR in review is refused (add_members status rule)', async () => {
    const { user, project, shared, actor } = await setup();
    const a = await consumer(project.id, shared.id);
    const cr = await openCr(project.id, user.id, [{ kind: 'screen', targetId: a.screen.id }]);
    await prisma.changeRequest.update({ where: { id: cr.id }, data: { status: 'in_review' } });
    await prisma.screen.update({ where: { id: a.screen.id }, data: { status: 'review' } });
    const before = await prisma.specRevision.count();
    const res = await updateSharedSpecCore(actor, shared.id, { logic: loc('B') });
    expect(res.success).toBe(false);
    expect(res.success ? '' : res.error).toContain(`CR-${cr.number}`);
    expect(await prisma.specRevision.count()).toBe(before);
    expect(await prisma.changeRequestMember.count({ where: { kind: 'shared_spec' } })).toBe(0);
  });

  it('partial membership: only the consumer screens held by the CR get its id on their fan-out rows', async () => {
    const { user, project, shared, actor } = await setup();
    const held = await consumer(project.id, shared.id);
    const loose = await consumer(project.id, shared.id);
    const cr = await openCr(project.id, user.id, [{ kind: 'screen', targetId: held.screen.id }]);
    expect((await updateSharedSpecCore(actor, shared.id, { logic: loc('B') })).success).toBe(true);
    const latest = (nodeId: string) => prisma.specRevision.findFirstOrThrow({ where: { nodeId }, orderBy: { createdAt: 'desc' } });
    expect((await latest(held.node.id)).changeRequestId).toBe(cr.id);
    expect((await latest(loose.node.id)).changeRequestId).toBeNull();
    expect((await prisma.changeRequestMember.findFirstOrThrow({ where: { kind: 'shared_spec' } })).changeRequestId).toBe(cr.id);
  });

  it('approved consumers: the edit hint suggests a change request; bulk-link (which never joins one) does not', async () => {
    const { project, shared, actor } = await setup();
    const a = await consumer(project.id, shared.id);
    await prisma.screen.update({ where: { id: a.screen.id }, data: { status: 'approved' } });
    const edit = await updateSharedSpecCore(actor, shared.id, { logic: loc('B') });
    expect(edit.success ? '' : edit.error).toContain('change request');
    const node = await createTestNode(a.screen.id, { badgeNumber: 9 });
    const link = await linkManyToSharedCore(actor, project.id, shared.id, [node.id]);
    expect(link.success).toBe(false);
    expect(link.success ? '' : link.error).toContain('must be reopened first');
    expect(link.success ? '' : link.error).not.toContain('change request');
  });

  describe('consumers held by several reopen CRs (ruling R10)', () => {
    async function approvedConsumer(projectId: string, sharedId: string, name: string) {
      const c = await consumer(projectId, sharedId);
      await prisma.screen.update({ where: { id: c.screen.id }, data: { status: 'approved', name } });
      return c;
    }

    it('merges them into the oldest: one open CR holds A, B and the shared spec; history re-stamped', async () => {
      const { project, shared, actor } = await setup();
      const a = await approvedConsumer(project.id, shared.id, 'Screen A');
      const b = await approvedConsumer(project.id, shared.id, 'Screen B');
      expect(await transitionScreenStatusCore(actor, a.screen.id, 'reopen', 'fix A')).toMatchObject({ success: true });
      expect(await transitionScreenStatusCore(actor, b.screen.id, 'reopen', 'fix B')).toMatchObject({ success: true });
      const [cr1, cr2] = await prisma.changeRequest.findMany({ where: { projectId: project.id }, orderBy: { number: 'asc' } });
      expect([cr1.number, cr2.number]).toEqual([1, 2]);
      // An edit B made while in CR-2.
      const bEdit = await prisma.specRevision.create({ data: { nodeId: b.node.id, actorId: actor.id, changeRequestId: cr2.id, data: {} } });

      const res = await updateSharedSpecCore(actor, shared.id, { logic: loc('B') });
      expect(res, JSON.stringify(res)).toMatchObject({ success: true });

      const open = await prisma.changeRequest.findMany({ where: { projectId: project.id, status: 'open' }, include: { members: true } });
      expect(open.map((c) => c.id)).toEqual([cr1.id]);
      expect(open[0].members.map((m) => `${m.kind}:${m.targetId}`).sort()).toEqual(
        [`screen:${a.screen.id}`, `screen:${b.screen.id}`, `shared_spec:${shared.id}`].sort(),
      );
      expect(open[0].members.every((m) => m.openLockKey === `${m.kind}:${m.targetId}`)).toBe(true);

      const closed = await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr2.id }, include: { members: true, events: { orderBy: { createdAt: 'asc' } } } });
      expect(closed).toMatchObject({ status: 'cancelled', closedById: actor.id });
      expect(closed.closedAt).not.toBeNull();
      expect(closed.members).toEqual([]);
      expect(closed.events.at(-1)).toMatchObject({ action: 'cancelled', data: { mergedInto: 'CR-1' } });

      const bReopen = await prisma.reviewEvent.findFirstOrThrow({ where: { screenId: b.screen.id, action: 'reopen' } });
      expect(bReopen.changeRequestId).toBe(cr1.id);
      for (const node of [a.node, b.node]) {
        expect((await prisma.specRevision.findFirstOrThrow({ where: { nodeId: node.id }, orderBy: { createdAt: 'desc' } })).changeRequestId).toBe(cr1.id);
      }
      expect((await prisma.specRevision.findUniqueOrThrow({ where: { id: bEdit.id } })).changeRequestId).toBe(cr1.id);
      expect(await prisma.specRevision.count({ where: { changeRequestId: cr2.id } })).toBe(0);
      expect(await prisma.reviewEvent.count({ where: { changeRequestId: cr2.id } })).toBe(0);
      const added = (await prisma.changeRequestEvent.findMany({ where: { changeRequestId: cr1.id, action: 'members_added' } })).map((e) => e.data);
      expect(added).toEqual(expect.arrayContaining([expect.objectContaining({ mergedFrom: ['CR-2'] }), expect.objectContaining({ auto: true })]));
    });

    it('one of them explicit: still refused, nothing merged', async () => {
      const { user, project, shared, actor } = await setup();
      const a = await approvedConsumer(project.id, shared.id, 'Screen A');
      const b = await consumer(project.id, shared.id);
      expect(await transitionScreenStatusCore(actor, a.screen.id, 'reopen', 'fix A')).toMatchObject({ success: true });
      const explicit = await openCr(project.id, user.id, [{ kind: 'screen', targetId: b.screen.id }]);
      const res = await updateSharedSpecCore(actor, shared.id, { logic: loc('B') });
      expect(res.success).toBe(false);
      expect(res.success ? '' : res.error).toContain(`CR-${explicit.number}`);
      expect(await prisma.changeRequest.count({ where: { status: 'cancelled' } })).toBe(0);
      expect(await prisma.changeRequestMember.count({ where: { changeRequestId: explicit.id } })).toBe(1);
    });
  });

  it('reopen S, edit its shared spec, then submit + approve S approves the CR and releases both members', async () => {
    const { actor } = await setup();
    const screen = await screenWith([{ written: true, confirmed: true }]);
    const shared = await createTestSharedSpec(screen.projectId, { logic: loc('A') });
    const node = await prisma.node.findFirstOrThrow({ where: { screenId: screen.id } });
    await withSharedSpecCoreBypass(() => prisma.spec.update({ where: { nodeId: node.id }, data: { logic: loc('A') as object, sharedSpecId: shared.id } }));
    expect(await transitionScreenStatusCore(actor, screen.id, 'submit', undefined)).toMatchObject({ success: true });
    expect(await transitionScreenStatusCore(actor, screen.id, 'approve', undefined)).toMatchObject({ success: true });
    expect(await transitionScreenStatusCore(actor, screen.id, 'reopen', 'x')).toMatchObject({ success: true });

    expect((await updateSharedSpecCore(actor, shared.id, { logic: loc('B') })).success).toBe(true);
    const cr = await prisma.changeRequest.findFirstOrThrow({ where: { projectId: screen.projectId } });
    expect(await prisma.changeRequestMember.count({ where: { changeRequestId: cr.id } })).toBe(2);

    expect(await transitionScreenStatusCore(actor, screen.id, 'submit', undefined)).toMatchObject({ success: true });
    expect(await transitionScreenStatusCore(actor, screen.id, 'approve', undefined)).toMatchObject({ success: true });
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } })).status).toBe('approved');
    const members = await prisma.changeRequestMember.findMany({ where: { changeRequestId: cr.id } });
    expect(members.every((m) => m.openLockKey === null)).toBe(true);
    const rev = await prisma.specRevision.findFirstOrThrow({ where: { nodeId: node.id }, orderBy: { createdAt: 'desc' } });
    expect(rev.changeRequestId).toBe(cr.id);
  });
});
