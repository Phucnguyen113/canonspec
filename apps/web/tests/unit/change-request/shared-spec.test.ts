// Shared spec edits follow the consumers' change request (CR design §7.5): the fan-out history
// rows carry the CR id, the shared spec joins as a member, and conflicting CRs refuse the edit.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma, withSharedSpecCoreBypass } from '@/lib/prisma';
import { claimMembers } from '@/lib/change-request/members';
import { updateSharedSpecCore } from '@/lib/spec-write/shared-spec-core';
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
