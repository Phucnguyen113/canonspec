// One-member change requests through the review state machine (CR design §7.3): reopening an
// approved screen, flow or overview opens a `kind: 'reopen'` CR; its later submit/approve/reject
// mirror onto that CR. Exercised only through the public cores the UI and MCP call.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { transitionFlowStatusCore, transitionOverviewStatusCore } from '@/lib/spec-write/narrative-review-core';
import { approveScreenByAgentCore } from '@/lib/spec-write/agent-approve-core';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { claimMembers } from '@/lib/change-request/members';
import { NeedsChangeRequestError } from '@/lib/change-request/errors';
import { addChangeRequestMembersCore } from '@/lib/change-request/core';
import { designImagePath } from '@/lib/uploads';
import {
  actorFor, createTestDesign, createTestFlow, createTestFlowStep, createTestOverview, createTestProject, createTestScreen, createTestSharedSpec, createTestUser, screenWith,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'cr-single-subject-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

type Admin = ReturnType<typeof actorFor>;
let admin: Admin;
beforeEach(async () => {
  await resetUnitTestDb();
  admin = actorFor(await createTestUser({ role: 'admin' }));
});

const ok = { success: true };

async function approvedScreen(name?: string) {
  const screen = await screenWith([{ written: true, confirmed: true }]);
  if (name) await prisma.screen.update({ where: { id: screen.id }, data: { name } });
  expect(await transitionScreenStatusCore(admin, screen.id, 'submit', undefined)).toMatchObject(ok);
  expect(await transitionScreenStatusCore(admin, screen.id, 'approve', undefined)).toMatchObject(ok);
  return screen;
}

const crsOf = (projectId: string) => prisma.changeRequest.findMany({ where: { projectId }, orderBy: { number: 'asc' } });
const crEvents = (id: string) =>
  prisma.changeRequestEvent.findMany({ where: { changeRequestId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }).then((r) => r.map((e) => e.action));

describe('screen', () => {
  it('reopen of an approved screen opens CR-1 with one member and stamps the reopen event', async () => {
    const screen = await approvedScreen('Login');
    // A design added while approved with no revision: reopen backfills it (pre-CR approved content).
    const design = await createTestDesign(screen.id, { label: 'Legacy' });
    await mkdir(path.dirname(designImagePath(screen.id, design.id)), { recursive: true });
    await writeFile(designImagePath(screen.id, design.id), Buffer.from('legacy-png'));

    expect(await transitionScreenStatusCore(admin, screen.id, 'reopen', 'fix the copy')).toMatchObject({ success: true, data: { status: 'draft' } });

    const [cr, ...rest] = await crsOf(screen.projectId);
    expect(rest).toEqual([]);
    expect(cr).toMatchObject({ number: 1, kind: 'reopen', status: 'open', reason: 'fix the copy', title: 'Login', createdById: admin.id, createdVia: 'ui', scopeApprovedById: admin.id });
    expect(cr.scopeApprovedAt).not.toBeNull();
    const members = await prisma.changeRequestMember.findMany({ where: { changeRequestId: cr.id } });
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ kind: 'screen', targetId: screen.id, openLockKey: `screen:${screen.id}` });
    const baseline = members[0].baseline as { kind: string; snapshotId: string };
    expect(baseline.kind).toBe('screen');
    expect(await prisma.screenSnapshot.findUniqueOrThrow({ where: { id: baseline.snapshotId } })).toMatchObject({ pinned: true });
    const reopenEvent = await prisma.reviewEvent.findFirstOrThrow({ where: { screenId: screen.id, action: 'reopen' } });
    expect(reopenEvent.changeRequestId).toBe(cr.id);
    expect(await crEvents(cr.id)).toEqual(['created', 'scope_approved']);
    // The reopen backfill records the approved design, not a change: never stamped.
    const backfill = await prisma.designRevision.findFirstOrThrow({ where: { designId: design.id } });
    expect(backfill).toMatchObject({ via: 'backfill', changeRequestId: null });

    // Numbers are per project.
    const other = await approvedScreen();
    expect(await transitionScreenStatusCore(admin, other.id, 'reopen', undefined)).toMatchObject(ok);
    expect((await crsOf(other.projectId)).map((c) => [c.number, c.reason])).toEqual([[1, '']]);
  });

  it('reopen -> submit -> approve mirrors onto the CR, releases it, and the next reopen is CR-2', async () => {
    const screen = await approvedScreen();
    await transitionScreenStatusCore(admin, screen.id, 'reopen', 'why');
    const [cr] = await crsOf(screen.projectId);

    expect(await transitionScreenStatusCore(admin, screen.id, 'submit', undefined)).toMatchObject({ success: true, data: { status: 'review' } });
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } })).status).toBe('in_review');
    expect(await transitionScreenStatusCore(admin, screen.id, 'approve', undefined)).toMatchObject({ success: true, data: { status: 'approved' } });

    const closed = await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } });
    expect(closed).toMatchObject({ status: 'approved', closedById: admin.id });
    expect(closed.closedAt).not.toBeNull();
    expect((await prisma.changeRequestMember.findFirstOrThrow({ where: { changeRequestId: cr.id } })).openLockKey).toBeNull();
    const stamped = await prisma.reviewEvent.findMany({ where: { screenId: screen.id, changeRequestId: cr.id } });
    expect(stamped.map((e) => e.action).sort()).toEqual(['approve', 'reopen', 'submit']);
    expect(await crEvents(cr.id)).toEqual(['created', 'scope_approved', 'submitted', 'approved']);

    expect(await transitionScreenStatusCore(admin, screen.id, 'reopen', undefined)).toMatchObject(ok);
    expect((await crsOf(screen.projectId)).map((c) => [c.number, c.status])).toEqual([[1, 'approved'], [2, 'open']]);
  });

  it('reopen -> submit -> reject puts the CR back to open', async () => {
    const screen = await approvedScreen();
    await transitionScreenStatusCore(admin, screen.id, 'reopen', undefined);
    await transitionScreenStatusCore(admin, screen.id, 'submit', undefined);
    expect(await transitionScreenStatusCore(admin, screen.id, 'reject', 'not yet')).toMatchObject({ success: true, data: { status: 'draft' } });
    const [cr] = await crsOf(screen.projectId);
    expect(cr.status).toBe('open');
    expect(await crEvents(cr.id)).toEqual(['created', 'scope_approved', 'submitted', 'rejected']);
    const reject = await prisma.reviewEvent.findFirstOrThrow({ where: { screenId: screen.id, action: 'reject' } });
    expect(reject.changeRequestId).toBe(cr.id);
  });

  it('reopen of a screen already held by an open CR is refused, naming it', async () => {
    const screen = await approvedScreen();
    const cr = await prisma.changeRequest.create({
      data: { projectId: screen.projectId, number: 7, title: 'Big', status: 'proposed', kind: 'explicit', createdById: admin.id },
    });
    await prisma.$transaction((tx) => claimMembers(tx, cr.id, [{ kind: 'screen', targetId: screen.id }], { actorId: admin.id, via: 'ui', pending: false }));
    const res = await transitionScreenStatusCore(admin, screen.id, 'reopen', undefined);
    expect(res).toMatchObject({ success: false });
    expect(!res.success && res.error).toContain('CR-7');
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } })).status).toBe('approved');
  });

  it('approveScreenByAgentCore on a reopened screen approves its CR too', async () => {
    const screen = await approvedScreen();
    await transitionScreenStatusCore(admin, screen.id, 'reopen', 'agent fix', { via: 'agent' });
    const fp = (await screenFingerprint(screen.id))!;
    expect(await approveScreenByAgentCore(admin, screen.id, { expectedFingerprint: fp })).toMatchObject({ success: true, data: { status: 'approved' } });
    const [cr] = await crsOf(screen.projectId);
    expect(cr).toMatchObject({ status: 'approved', createdVia: 'agent' });
    const events = await prisma.changeRequestEvent.findMany({ where: { changeRequestId: cr.id } });
    expect(events.every((e) => e.via === 'agent')).toBe(true);
  });

  it('a screen in a two-member CR cannot change status on its own', async () => {
    const screen = await screenWith([{ written: true, confirmed: true }]);
    const second = await createTestScreen(screen.projectId);
    const cr = await prisma.changeRequest.create({
      data: { projectId: screen.projectId, number: 3, title: 'Two', status: 'open', kind: 'explicit', createdById: admin.id },
    });
    await prisma.$transaction((tx) =>
      claimMembers(tx, cr.id, [{ kind: 'screen', targetId: screen.id }, { kind: 'screen', targetId: second.id }], { actorId: admin.id, via: 'ui', pending: false }),
    );
    const res = await transitionScreenStatusCore(admin, screen.id, 'submit', undefined);
    expect(res).toMatchObject({ success: false });
    expect(!res.success && res.error).toContain('CR-3');
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } })).status).toBe('draft');
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } })).status).toBe('open');
  });

  it('an ever-approved draft screen outside any CR cannot be submitted', async () => {
    const screen = await approvedScreen();
    // Pre-feature data: reopened before change requests existed.
    await prisma.screen.update({ where: { id: screen.id }, data: { status: 'draft' } });
    const res = await transitionScreenStatusCore(admin, screen.id, 'submit', undefined);
    expect(res).toEqual({ success: false, error: new NeedsChangeRequestError().message });
    // It is a draft already: the advice is to put it in a change request, not to reopen it.
    expect(new NeedsChangeRequestError().message).toContain('change request');
    expect(new NeedsChangeRequestError().message).not.toContain('reopen');
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } })).status).toBe('draft');
  });

  it('a mirrored submit is refused while the CR has a pending member, like a CR submit', async () => {
    const screen = await approvedScreen('Login');
    expect(await transitionScreenStatusCore(admin, screen.id, 'reopen', 'x')).toMatchObject(ok);
    const [cr] = await crsOf(screen.projectId);
    const shared = await createTestSharedSpec(screen.projectId, { name: 'Late rule' });
    const added = await addChangeRequestMembersCore(admin, cr.id, [{ kind: 'shared_spec', targetId: shared.id }]);
    expect(added).toMatchObject({ success: true, data: { members: expect.arrayContaining([expect.objectContaining({ targetId: shared.id, pending: true })]) } });

    const res = await transitionScreenStatusCore(admin, screen.id, 'submit', undefined);
    expect(res.success).toBe(false);
    expect(res.success ? '' : res.error).toContain('Late rule');
    expect((await prisma.screen.findUniqueOrThrow({ where: { id: screen.id } })).status).toBe('draft');
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } })).status).toBe('open');
  });

  it('a never-approved screen submits and approves without a CR', async () => {
    const screen = await approvedScreen();
    expect(await crsOf(screen.projectId)).toEqual([]);
    const events = await prisma.reviewEvent.findMany({ where: { screenId: screen.id } });
    expect(events.every((e) => e.changeRequestId === null)).toBe(true);
  });
});

describe('flow', () => {
  async function approvedFlow() {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });
    const flow = await createTestFlow(project.id);
    await createTestFlowStep(flow.id, { screenId: screen.id });
    expect(await transitionFlowStatusCore(admin, flow.id, 'submit')).toMatchObject(ok);
    expect(await transitionFlowStatusCore(admin, flow.id, 'approve')).toMatchObject(ok);
    return flow;
  }
  const flowEvents = (flowId: string) => prisma.narrativeReviewEvent.findMany({ where: { flowId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });

  it('reopen -> submit -> approve runs through a one-member CR', async () => {
    const flow = await approvedFlow();
    expect(await transitionFlowStatusCore(admin, flow.id, 'reopen', 'rename step')).toMatchObject({ success: true, data: { status: 'draft' } });
    const [cr] = await crsOf(flow.projectId);
    expect(cr).toMatchObject({ number: 1, kind: 'reopen', status: 'open', reason: 'rename step' });
    expect(await prisma.changeRequestMember.findFirstOrThrow({ where: { changeRequestId: cr.id } })).toMatchObject({ kind: 'flow', targetId: flow.id });

    await transitionFlowStatusCore(admin, flow.id, 'submit');
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } })).status).toBe('in_review');
    await transitionFlowStatusCore(admin, flow.id, 'approve');
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } })).status).toBe('approved');
    const events = await flowEvents(flow.id);
    expect(events.map((e) => [e.action, e.changeRequestId])).toEqual([
      ['submit', null], ['approve', null], ['reopen', cr.id], ['submit', cr.id], ['approve', cr.id],
    ]);
  });

  it('reopen -> submit -> reject puts the CR back to open; a forced draft cannot be submitted', async () => {
    const flow = await approvedFlow();
    await transitionFlowStatusCore(admin, flow.id, 'reopen');
    await transitionFlowStatusCore(admin, flow.id, 'submit');
    expect(await transitionFlowStatusCore(admin, flow.id, 'reject', 'no')).toMatchObject({ success: true, data: { status: 'draft' } });
    const [cr] = await crsOf(flow.projectId);
    expect(cr.status).toBe('open');

    const other = await approvedFlow();
    await prisma.flow.update({ where: { id: other.id }, data: { status: 'draft' } });
    expect(await transitionFlowStatusCore(admin, other.id, 'submit')).toEqual({ success: false, error: new NeedsChangeRequestError().message });
  });
});

describe('overview', () => {
  async function approvedOverview() {
    const project = await createTestProject();
    await createTestOverview(project.id);
    expect(await transitionOverviewStatusCore(admin, project.id, 'submit')).toMatchObject(ok);
    expect(await transitionOverviewStatusCore(admin, project.id, 'approve')).toMatchObject(ok);
    return project;
  }

  it('reopen -> submit -> approve runs through a one-member CR', async () => {
    const project = await approvedOverview();
    const overview = await prisma.projectOverview.findUniqueOrThrow({ where: { projectId: project.id } });
    expect(await transitionOverviewStatusCore(admin, project.id, 'reopen', 'new actor')).toMatchObject({ success: true, data: { status: 'draft' } });
    const [cr] = await crsOf(project.id);
    expect(cr).toMatchObject({ number: 1, kind: 'reopen', status: 'open', reason: 'new actor', title: project.name });
    expect(await prisma.changeRequestMember.findFirstOrThrow({ where: { changeRequestId: cr.id } })).toMatchObject({ kind: 'overview', targetId: overview.id });

    await transitionOverviewStatusCore(admin, project.id, 'submit');
    await transitionOverviewStatusCore(admin, project.id, 'approve');
    expect((await prisma.changeRequest.findUniqueOrThrow({ where: { id: cr.id } })).status).toBe('approved');
    const stamped = await prisma.narrativeReviewEvent.findMany({ where: { overviewId: overview.id, changeRequestId: cr.id } });
    expect(stamped.map((e) => e.action).sort()).toEqual(['approve', 'reopen', 'submit']);
  });

  it('reopen -> submit -> reject puts the CR back to open', async () => {
    const project = await approvedOverview();
    await transitionOverviewStatusCore(admin, project.id, 'reopen');
    await transitionOverviewStatusCore(admin, project.id, 'submit');
    expect(await transitionOverviewStatusCore(admin, project.id, 'reject', 'no')).toMatchObject({ success: true, data: { status: 'draft' } });
    expect((await crsOf(project.id))[0].status).toBe('open');
  });
});
