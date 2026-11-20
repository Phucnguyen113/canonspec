// Change request lifecycle (CR design §7.2–7.6): create -> approve scope (reopen members) -> edit
// -> submit all -> approve all / reject all, plus scope expansion, member removal and cancel.
// Exercised through the cores plan 2 (MCP) and plan 3 (UI) will call.
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma, withSharedSpecCoreBypass } from '@/lib/prisma';
import * as record from '@/lib/design-history/record';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { loadFlowReadiness, transitionFlowStatusCore } from '@/lib/spec-write/narrative-review-core';
import { deleteFlowCore } from '@/lib/spec-write/flows-core';
import { deleteSharedSpecCore } from '@/lib/spec-write/shared-spec-core';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { openMembershipFor } from '@/lib/change-request/members';
import { ChangeRequestHasChangesError } from '@/lib/change-request/errors';
import { BusinessError } from '@/lib/spec-write/errors';
import {
  addChangeRequestMembersCore, approveChangeRequestCore, approveChangeRequestExpansionCore, approveChangeRequestScopeCore,
  cancelChangeRequestCore, createChangeRequestCore, getChangeRequestCore, listChangeRequestsCore, rejectChangeRequestCore,
  removeChangeRequestMemberCore, submitChangeRequestCore, updateChangeRequestTextCore, type ChangeRequestDTO,
} from '@/lib/change-request/core';
import { designImagePath } from '@/lib/uploads';
import { SUBMIT_BLOCKED_ERROR } from '@canonspec/shared';
import {
  actorFor, createTestDesign, createTestFlow, createTestFlowStep, createTestNode, createTestProject, createTestScreen, createTestSharedSpec,
  createTestUser, grantProject, loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'cr-core-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Actor = ReturnType<typeof actorFor>;
let admin: Actor;
beforeEach(async () => {
  await resetUnitTestDb();
  admin = actorFor(await createTestUser({ role: 'admin' }));
});

const ui = { via: 'ui' as const };

/** A screen with one written, anchor-confirmed item: submit readiness 'ready'. */
async function readyScreen(projectId: string, name: string) {
  const screen = await createTestScreen(projectId, { status: 'draft', name });
  const section = await prisma.section.create({ data: { screenId: screen.id, code: 'S1', name: loc('S') as unknown as object, order: 0 } });
  const node = await createTestNode(screen.id, { badgeNumber: 1, sectionId: section.id, anchorStatus: 'confirmed' });
  await prisma.spec.create({ data: { nodeId: node.id, required: false, logic: loc('rule') as unknown as object } });
  return { ...screen, nodeId: node.id };
}

async function approvedScreen(projectId: string, name: string) {
  const screen = await readyScreen(projectId, name);
  expect(await transitionScreenStatusCore(admin, screen.id, 'submit', undefined)).toMatchObject({ success: true });
  expect(await transitionScreenStatusCore(admin, screen.id, 'approve', undefined)).toMatchObject({ success: true });
  return screen;
}

async function approvedFlow(projectId: string, stepScreenId: string) {
  const flow = await createTestFlow(projectId);
  await createTestFlowStep(flow.id, { screenId: stepScreenId });
  expect(await transitionFlowStatusCore(admin, flow.id, 'submit')).toMatchObject({ success: true });
  expect(await transitionFlowStatusCore(admin, flow.id, 'approve')).toMatchObject({ success: true });
  return flow;
}

function expectOk<T>(res: { success: true; data: T } | { success: false; error: string }): T {
  if (!res.success) throw new Error(`expected success, got: ${res.error}`);
  return res.data;
}

function expectError(res: { success: boolean; error?: string }): string {
  expect(res.success).toBe(false);
  return (res as { error: string }).error;
}

const screen = (id: string) => ({ kind: 'screen' as const, targetId: id });
const statusOf = async (id: string) => (await prisma.screen.findUniqueOrThrow({ where: { id } })).status;
const crRow = (id: string) => prisma.changeRequest.findUniqueOrThrow({ where: { id } });
const crEvents = (id: string) =>
  prisma.changeRequestEvent.findMany({ where: { changeRequestId: id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
const memberFor = (dto: ChangeRequestDTO, targetId: string) => {
  const m = dto.members.find((x) => x.targetId === targetId);
  if (!m) throw new Error(`no member for ${targetId}`);
  return m;
};
/** A design revision on the screen, stamped with `changeRequestId` (as a design edit made while
 * the screen is held by that CR would be). */
let designRevisionSeq = 0;
async function stampDesignRevision(screenId: string, changeRequestId: string | null) {
  designRevisionSeq += 1;
  await prisma.designRevision.create({
    data: {
      screenId, changeRequestId, label: 'Design', number: designRevisionSeq, kind: 'replaced', via: 'agent',
      width: 400, height: 300, imageHash: `hash-${designRevisionSeq}`, pool: [],
    },
  });
}
const editItem = (nodeId: string, text: string) => prisma.node.update({ where: { id: nodeId }, data: { itemName: loc(text) as unknown as object } });

async function openCr(projectId: string, targets: { kind: 'screen' | 'flow'; targetId: string }[], title = 'Change') {
  const cr = expectOk(await createChangeRequestCore(admin, { projectId, title, reason: 'why', members: targets }, ui));
  expectOk(await approveChangeRequestScopeCore(admin, cr.id, 'go ahead', ui));
  return cr;
}

describe('create', () => {
  it('a shared spec member pulls in its approved consumers; status proposed; a viewer is refused', async () => {
    const project = await createTestProject();
    const consumer = await approvedScreen(project.id, 'Consumer');
    const draft = await readyScreen(project.id, 'Draft consumer');
    const shared = await createTestSharedSpec(project.id, { name: 'Shared rule' });
    for (const s of [consumer, draft]) {
      const node = await createTestNode(s.id, { badgeNumber: 2 });
      await withSharedSpecCoreBypass(() => prisma.spec.create({ data: { nodeId: node.id, logic: {}, sharedSpecId: shared.id } }));
    }

    const dto = expectOk(
      await createChangeRequestCore(admin, { projectId: project.id, title: 'Shared rule wording', reason: 'legal', members: [{ kind: 'shared_spec', targetId: shared.id }] }, ui),
    );
    expect(dto).toMatchObject({ code: 'CR-1', projectId: project.id, title: 'Shared rule wording', reason: 'legal', status: 'proposed', kind: 'explicit' });
    expect(dto.members.map((m) => `${m.kind}:${m.targetId}`).sort()).toEqual([`screen:${consumer.id}`, `shared_spec:${shared.id}`].sort());
    expect(memberFor(dto, consumer.id)).toMatchObject({ targetName: 'Consumer', status: 'approved', pending: false, isNew: false, changed: false });
    expect(memberFor(dto, shared.id)).toMatchObject({ status: null, changed: false });
    expect((await crEvents(dto.id)).map((e) => e.action)).toEqual(['created']);
    // Proposed: nothing reopened yet.
    expect(await statusOf(consumer.id)).toBe('approved');

    const viewer = await createTestUser({ role: 'viewer', grantExisting: false });
    await grantProject(viewer.id, project.id, []);
    const refused = await createChangeRequestCore(actorFor(viewer), { projectId: project.id, title: 'x', reason: '', members: [screen(draft.id)] }, ui);
    expectError(refused);
    expect(await prisma.changeRequest.count()).toBe(1);

    expect(expectOk(await listChangeRequestsCore(project.id)).map((c) => c.code)).toEqual(['CR-1']);
    expect(expectOk(await listChangeRequestsCore(project.id, 'open'))).toEqual([]);
  });
});

describe('approve scope', () => {
  it('reopens 3 approved screens and 1 approved flow in one go, each reopen stamped; an editor is refused', async () => {
    const project = await createTestProject();
    const [a, b, c] = [await approvedScreen(project.id, 'A'), await approvedScreen(project.id, 'B'), await approvedScreen(project.id, 'C')];
    const flow = await approvedFlow(project.id, a.id);
    const cr = expectOk(
      await createChangeRequestCore(admin, { projectId: project.id, title: 'Four', reason: 'r', members: [screen(a.id), screen(b.id), screen(c.id), { kind: 'flow', targetId: flow.id }] }, ui),
    );

    const editor = await createTestUser({ role: 'editor', grantExisting: false });
    await grantProject(editor.id, project.id, ['editor']);
    expectError(await approveChangeRequestScopeCore(actorFor(editor), cr.id, undefined, ui));
    expect((await crRow(cr.id)).status).toBe('proposed');
    expect(await statusOf(a.id)).toBe('approved');

    const dto = expectOk(await approveChangeRequestScopeCore(admin, cr.id, 'go', ui));
    expect(dto.status).toBe('open');
    expect(dto.members.map((m) => m.status)).toEqual(['draft', 'draft', 'draft', 'draft']);
    for (const s of [a, b, c]) {
      const reopen = await prisma.reviewEvent.findFirstOrThrow({ where: { screenId: s.id, action: 'reopen' } });
      expect(reopen).toMatchObject({ changeRequestId: cr.id, note: 'go' });
    }
    const flowReopen = await prisma.narrativeReviewEvent.findFirstOrThrow({ where: { flowId: flow.id, action: 'reopen' } });
    expect(flowReopen.changeRequestId).toBe(cr.id);
    expect(await crRow(cr.id)).toMatchObject({ status: 'open', scopeApprovedById: admin.id });
    // Each member is its own subject: no extra one-member CRs were opened.
    expect(await prisma.changeRequest.count()).toBe(1);
  });

});

describe('claim-time checks', () => {
  it('a target in review is refused when the CR is created or a member is added (spec §7.2), naming it', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'Approved one');
    const r = await readyScreen(project.id, 'Under review');
    expectOk(await transitionScreenStatusCore(admin, r.id, 'submit', undefined));

    const refused = expectError(await createChangeRequestCore(admin, { projectId: project.id, title: 'T', reason: '', members: [screen(a.id), screen(r.id)] }, ui));
    expect(refused).toContain('in review');
    expect(refused).toContain('Under review');
    expect(await prisma.changeRequest.count()).toBe(0);

    const cr = expectOk(await createChangeRequestCore(admin, { projectId: project.id, title: 'T', reason: '', members: [screen(a.id)] }, ui));
    expect(expectError(await addChangeRequestMembersCore(admin, cr.id, [screen(r.id)], ui))).toContain('Under review');
    expect(expectOk(await getChangeRequestCore(cr.id)).members).toHaveLength(1);
    // The screen is not held by anything: it can still be approved or rejected on its own.
    expectOk(await transitionScreenStatusCore(admin, r.id, 'approve', undefined));
  });

  it('isNew is accepted only for a draft that was never approved', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'Approved before');
    const reopened = await approvedScreen(project.id, 'Reopened draft');
    // A draft that was approved once (reopened before change requests: no CR holds it).
    await prisma.screen.update({ where: { id: reopened.id }, data: { status: 'draft' } });
    const fresh = await readyScreen(project.id, 'Fresh draft');
    const cr = expectOk(await createChangeRequestCore(admin, { projectId: project.id, title: 'T', reason: '', members: [screen(fresh.id)] }, ui));

    for (const s of [a, reopened]) {
      const error = expectError(await addChangeRequestMembersCore(admin, cr.id, [{ ...screen(s.id), isNew: true }], ui));
      expect(error).toContain(s.name);
      expect(error).toContain('new');
    }
    expect(expectOk(await getChangeRequestCore(cr.id)).members.map((m) => m.targetId)).toEqual([fresh.id]);
    const other = await readyScreen(project.id, 'Another fresh draft');
    expect(memberFor(expectOk(await addChangeRequestMembersCore(admin, cr.id, [{ ...screen(other.id), isNew: true }], ui)), other.id).isNew).toBe(true);
  });
});

describe('submit', () => {
  it('with one incomplete screen: the error names that screen and nothing moves', async () => {
    const project = await createTestProject();
    const good = await approvedScreen(project.id, 'Complete screen');
    const bad = await approvedScreen(project.id, 'Incomplete screen');
    const cr = await openCr(project.id, [screen(good.id), screen(bad.id)]);
    await prisma.spec.delete({ where: { nodeId: bad.nodeId } });

    const error = expectError(await submitChangeRequestCore(admin, cr.id, { ...ui, acknowledgeIncomplete: true }));
    expect(error).toContain(SUBMIT_BLOCKED_ERROR);
    expect(error).toContain('Incomplete screen');
    expect(error).not.toContain('Complete screen');
    expect(await statusOf(good.id)).toBe('draft');
    expect(await statusOf(bad.id)).toBe('draft');
    expect((await crRow(cr.id)).status).toBe('open');
  });
});

describe('full path', () => {
  it('create -> scope -> edit -> submit -> approve: members approved, snapshots pinned, locks released, events in order', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const b = await approvedScreen(project.id, 'B');
    // The flow walks through A, which is in the same CR: A is approved together with it, so the
    // flow's submit needs no acknowledgement.
    const flow = await approvedFlow(project.id, a.id);
    const cr = await openCr(project.id, [screen(a.id), screen(b.id), { kind: 'flow', targetId: flow.id }]);

    await editItem(a.nodeId, 'Renamed');
    expect(memberFor(expectOk(await getChangeRequestCore(cr.id)), a.id).changed).toBe(true);
    expect(memberFor(expectOk(await getChangeRequestCore(cr.id)), b.id).changed).toBe(false);

    expect(expectOk(await submitChangeRequestCore(admin, cr.id, ui)).status).toBe('in_review');
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual(['review', 'review']);
    const dto = expectOk(await approveChangeRequestCore(admin, cr.id, ui));

    expect(dto.status).toBe('approved');
    expect(dto.members.map((m) => m.status)).toEqual(['approved', 'approved', 'approved']);
    for (const s of [a, b]) {
      const fp = await screenFingerprint(s.id);
      expect(await prisma.screenSnapshot.findFirst({ where: { screenId: s.id, fingerprint: fp!, pinned: true } })).not.toBeNull();
      const stamped = await prisma.reviewEvent.findMany({ where: { screenId: s.id, changeRequestId: cr.id }, orderBy: { createdAt: 'asc' } });
      expect(stamped.map((e) => e.action)).toEqual(['reopen', 'submit', 'approve']);
    }
    expect((await prisma.changeRequestMember.findMany({ where: { changeRequestId: cr.id } })).every((m) => m.openLockKey === null)).toBe(true);
    expect(await openMembershipFor(prisma, screen(a.id))).toBeNull();
    expect(await crRow(cr.id)).toMatchObject({ status: 'approved', closedById: admin.id });
    expect((await crEvents(cr.id)).map((e) => e.action)).toEqual(['created', 'scope_approved', 'submitted', 'approved']);
  });
});

describe('approve', () => {
  it('approve rolls back all members when the second one fails', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const b = await approvedScreen(project.id, 'B');
    const cr = await openCr(project.id, [screen(a.id), screen(b.id)]);
    // Designs with no revision yet: approve stages a baseline copy of each before its transaction.
    for (const s of [a, b]) {
      const design = await createTestDesign(s.id);
      await mkdir(path.dirname(designImagePath(s.id, design.id)), { recursive: true });
      await writeFile(designImagePath(s.id, design.id), Buffer.from(`png-${s.id}`));
    }
    expectOk(await submitChangeRequestCore(admin, cr.id, ui));

    const [, second] = [a.id, b.id].sort();
    const realStage = record.stageApprovalBaselines;
    const staged: string[] = [];
    vi.spyOn(record, 'stageApprovalBaselines').mockImplementation(async (screenId) => {
      const map = await realStage(screenId);
      staged.push(...[...map.values()].map((i) => i.path));
      return map;
    });
    const realPin = record.pinApprovalInTx;
    vi.spyOn(record, 'pinApprovalInTx').mockImplementation(async (tx, screenId, event, baselines) => {
      if (screenId === second) throw new Error('injected approve failure');
      return realPin(tx, screenId, event, baselines);
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    expectError(await approveChangeRequestCore(admin, cr.id, ui));
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('approveChangeRequestCore'), expect.objectContaining({ message: 'injected approve failure' }));

    expect(staged).toHaveLength(2);
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual(['review', 'review']);
    expect((await crRow(cr.id)).status).toBe('in_review');
    expect(await prisma.reviewEvent.count({ where: { changeRequestId: cr.id, action: 'approve' } })).toBe(0);
    expect(await prisma.designRevision.count({ where: { screenId: { in: [a.id, b.id] } } })).toBe(0);
    for (const s of [a, b]) expect(await readdir(path.join(uploads, s.id, 'rev')).catch(() => [])).toEqual([]);
    expect((await prisma.changeRequestMember.findMany({ where: { changeRequestId: cr.id } })).every((m) => m.openLockKey !== null)).toBe(true);
  });
});

describe('reject', () => {
  it('puts every member back to draft with its own note; the CR event keeps the member notes', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const b = await approvedScreen(project.id, 'B');
    const cr = await openCr(project.id, [screen(a.id), screen(b.id)]);
    expectOk(await submitChangeRequestCore(admin, cr.id, ui));
    const memberA = memberFor(expectOk(await getChangeRequestCore(cr.id)), a.id);

    expectError(await rejectChangeRequestCore(admin, cr.id, { note: '  ' }, ui));
    expect((await crRow(cr.id)).status).toBe('in_review');

    const dto = expectOk(await rejectChangeRequestCore(admin, cr.id, { note: 'overall', memberNotes: { [memberA.id]: 'fix A' } }, ui));
    expect(dto.status).toBe('open');
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual(['draft', 'draft']);
    expect(await prisma.reviewEvent.findFirstOrThrow({ where: { screenId: a.id, action: 'reject' } })).toMatchObject({ note: 'fix A', changeRequestId: cr.id });
    expect(await prisma.reviewEvent.findFirstOrThrow({ where: { screenId: b.id, action: 'reject' } })).toMatchObject({ note: 'overall', changeRequestId: cr.id });
    const rejected = (await crEvents(cr.id)).at(-1)!;
    expect(rejected).toMatchObject({ action: 'rejected', note: 'overall', data: { memberNotes: { [memberA.id]: 'fix A' } } });
  });
});

describe('scope expansion', () => {
  it('members added while open are pending; submit is refused until the expansion is approved, which reopens them', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const late = await approvedScreen(project.id, 'Late joiner');
    const cr = await openCr(project.id, [screen(a.id)]);

    const added = expectOk(await addChangeRequestMembersCore(admin, cr.id, [screen(late.id)], ui));
    expect(memberFor(added, late.id)).toMatchObject({ pending: true, status: 'approved' });
    // A screen created in the CR has nothing to reopen: it joins active, not pending.
    const created = await readyScreen(project.id, 'Created in the CR');
    const withNew = expectOk(await addChangeRequestMembersCore(admin, cr.id, [{ ...screen(created.id), isNew: true }], ui));
    expect(memberFor(withNew, created.id)).toMatchObject({ isNew: true, pending: false, status: 'draft' });
    // Pending members and readiness failures come back in one error.
    await prisma.spec.delete({ where: { nodeId: a.nodeId } });
    const refused = expectError(await submitChangeRequestCore(admin, cr.id, ui));
    expect(refused).toContain('Late joiner');
    expect(refused).toContain(SUBMIT_BLOCKED_ERROR);
    expect(refused).not.toContain('Created in the CR');
    await prisma.spec.create({ data: { nodeId: a.nodeId, required: false, logic: loc('rule') as unknown as object } });
    expect((await crRow(cr.id)).status).toBe('open');

    const expanded = expectOk(await approveChangeRequestExpansionCore(admin, cr.id, [memberFor(added, late.id).id], ui));
    expect(memberFor(expanded, late.id)).toMatchObject({ pending: false, status: 'draft' });
    expect((await prisma.reviewEvent.findFirstOrThrow({ where: { screenId: late.id, action: 'reopen' } })).changeRequestId).toBe(cr.id);
    expect(expectOk(await submitChangeRequestCore(admin, cr.id, ui)).status).toBe('in_review');
    expect((await crEvents(cr.id)).map((e) => e.action)).toEqual(['created', 'scope_approved', 'members_added', 'members_added', 'expansion_approved', 'submitted']);
  });
});

describe('remove member', () => {
  it('an unchanged reopened member is approved again and its lock freed; a changed one is refused', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'Edited screen');
    const b = await approvedScreen(project.id, 'Untouched screen');
    const c = await approvedScreen(project.id, 'Stays screen');
    const cr = await openCr(project.id, [screen(a.id), screen(b.id), screen(c.id)]);
    const dto = expectOk(await getChangeRequestCore(cr.id));

    const after = expectOk(await removeChangeRequestMemberCore(admin, cr.id, memberFor(dto, b.id).id, ui));
    expect(after.members.map((m) => m.targetId).sort()).toEqual([a.id, c.id].sort());
    expect(await statusOf(b.id)).toBe('approved');
    expect(await openMembershipFor(prisma, screen(b.id))).toBeNull();

    await editItem(a.nodeId, 'Changed');
    expect(expectError(await removeChangeRequestMemberCore(admin, cr.id, memberFor(dto, a.id).id, ui))).toContain('Edited screen');
    expect(await statusOf(a.id)).toBe('draft');
    expect((await openMembershipFor(prisma, screen(a.id)))?.changeRequestId).toBe(cr.id);
  });

  it('a refused re-approval names the member', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'Stays');
    const b = await approvedScreen(project.id, 'Leaves');
    const cr = await openCr(project.id, [screen(a.id), screen(b.id)]);
    vi.spyOn(record, 'pinApprovalInTx').mockImplementation(async () => {
      throw new BusinessError('design pin refused');
    });
    const error = expectError(await removeChangeRequestMemberCore(admin, cr.id, memberFor(expectOk(await getChangeRequestCore(cr.id)), b.id).id, ui));
    expect(error).toContain('Leaves');
    expect(error).toContain('design pin refused');
    expect(await statusOf(b.id)).toBe('draft');
  });

  it('a screen with a design edited in the CR cannot be removed, even with its spec unchanged', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'Stays');
    const b = await approvedScreen(project.id, 'Design edited');
    const cr = await openCr(project.id, [screen(a.id), screen(b.id)]);
    await stampDesignRevision(b.id, cr.id);
    expect(memberFor(expectOk(await getChangeRequestCore(cr.id)), b.id).changed).toBe(true);

    const error = expectError(await removeChangeRequestMemberCore(admin, cr.id, memberFor(expectOk(await getChangeRequestCore(cr.id)), b.id).id, ui));
    expect(error).toContain('Design edited');
    expect(error).toContain('design');
    expect(await statusOf(b.id)).toBe('draft');
    expect((await openMembershipFor(prisma, screen(b.id)))?.changeRequestId).toBe(cr.id);
  });

  it('the last member cannot be removed: cancel the change request instead', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'Only screen');
    const cr = await openCr(project.id, [screen(a.id)]);
    const error = expectError(await removeChangeRequestMemberCore(admin, cr.id, expectOk(await getChangeRequestCore(cr.id)).members[0].id, ui));
    expect(error).toContain('cancel');
    expect(error).toContain('Only screen');
    expect(await statusOf(a.id)).toBe('draft');
    expect(expectOk(await getChangeRequestCore(cr.id)).members).toHaveLength(1);
  });
});

describe('cancel', () => {
  it('is refused while a reopened member has changes; after reverting, cancel re-approves them; isNew drafts do not block', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'Edited screen');
    const b = await approvedScreen(project.id, 'Untouched screen');
    const fresh = await readyScreen(project.id, 'Brand new screen');
    // Not created in the CR, but never approved either: its edits never block a cancel.
    const unapproved = await readyScreen(project.id, 'Never approved screen');
    const cr = expectOk(
      await createChangeRequestCore(admin, { projectId: project.id, title: 'T', reason: '', members: [screen(a.id), screen(b.id), screen(unapproved.id)] }, ui),
    );
    expect(memberFor(expectOk(await addChangeRequestMembersCore(admin, cr.id, [{ ...screen(fresh.id), isNew: true }], ui)), fresh.id)).toMatchObject({
      isNew: true,
      pending: false,
    });
    expectOk(await approveChangeRequestScopeCore(admin, cr.id, undefined, ui));
    await editItem(fresh.nodeId, 'New item text');
    await editItem(unapproved.nodeId, 'Draft edit');
    await editItem(a.nodeId, 'Changed');

    const error = expectError(await cancelChangeRequestCore(admin, cr.id, 'never mind', ui));
    expect(error).toContain(new ChangeRequestHasChangesError([]).message.split(':')[0]);
    expect(error).toContain('Edited screen');
    expect(error).not.toContain('Untouched screen');
    expect(error).not.toContain('Brand new screen');
    expect(error).not.toContain('Never approved screen');
    expect((await crRow(cr.id)).status).toBe('open');

    await editItem(a.nodeId, 'Item');
    const dto = expectOk(await cancelChangeRequestCore(admin, cr.id, 'never mind', ui));
    expect(dto.status).toBe('cancelled');
    expect([await statusOf(a.id), await statusOf(b.id), await statusOf(fresh.id), await statusOf(unapproved.id)]).toEqual(['approved', 'approved', 'draft', 'draft']);
    expect(await openMembershipFor(prisma, screen(unapproved.id))).toBeNull();
    expect((await prisma.changeRequestMember.findMany({ where: { changeRequestId: cr.id } })).every((m) => m.openLockKey === null)).toBe(true);
    expect(await crRow(cr.id)).toMatchObject({ status: 'cancelled', closedById: admin.id });
    expect((await crEvents(cr.id)).at(-1)).toMatchObject({ action: 'cancelled', note: 'never mind' });
  });

  it('is refused while a reopened screen has a design edited in the CR, though its spec is unchanged', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'Design edited');
    const b = await approvedScreen(project.id, 'Untouched');
    const cr = await openCr(project.id, [screen(a.id), screen(b.id)]);
    // A revision stamped by another CR (or none) does not count.
    await stampDesignRevision(b.id, null);
    await stampDesignRevision(a.id, cr.id);

    const error = expectError(await cancelChangeRequestCore(admin, cr.id, 'stop', ui));
    expect(error).toContain('Design edited');
    expect(error).not.toContain('Untouched');
    expect((await crRow(cr.id)).status).toBe('open');
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual(['draft', 'draft']);
  });

  it("re-approves unchanged members without re-running today's readiness gate", async () => {
    const project = await createTestProject();
    await prisma.project.update({ where: { id: project.id }, data: { primaryLanguage: 'en' } });
    const a = await approvedScreen(project.id, 'A');
    const flow = await createTestFlow(project.id, { name: { vi: '', en: 'Checkout', ja: '' }, purpose: { vi: '', en: 'Buy', ja: '' } });
    await createTestFlowStep(flow.id, { screenId: a.id, note: { vi: '', en: 'Pay', ja: '' }, title: { vi: '', en: 'Pay', ja: '' } });
    expectOk(await transitionFlowStatusCore(admin, flow.id, 'submit'));
    expectOk(await transitionFlowStatusCore(admin, flow.id, 'approve'));
    // Flow only: a screen's content key covers the project language, a flow's does not.
    const cr = await openCr(project.id, [{ kind: 'flow', targetId: flow.id }]);
    // The content is untouched, but under today's primary language the flow is incomplete.
    await prisma.project.update({ where: { id: project.id }, data: { primaryLanguage: 'vi' } });
    expect((await loadFlowReadiness(flow.id))?.verdict).toBe('blocked');
    expect(memberFor(expectOk(await getChangeRequestCore(cr.id)), flow.id).changed).toBe(false);

    expect(expectOk(await cancelChangeRequestCore(admin, cr.id, undefined, ui)).status).toBe('cancelled');
    expect((await prisma.flow.findUniqueOrThrow({ where: { id: flow.id } })).status).toBe('approved');
    const reapproval = await prisma.narrativeReviewEvent.findMany({ where: { flowId: flow.id, changeRequestId: cr.id }, orderBy: { createdAt: 'asc' } });
    expect(reapproval.map((e) => e.action)).toEqual(['reopen', 'submit', 'approve']);
  });

  it('from proposed only releases the locks', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const cr = expectOk(await createChangeRequestCore(admin, { projectId: project.id, title: 'T', reason: '', members: [screen(a.id)] }, ui));
    expect(expectOk(await cancelChangeRequestCore(admin, cr.id, undefined, ui)).status).toBe('cancelled');
    expect(await statusOf(a.id)).toBe('approved');
    expect(await openMembershipFor(prisma, screen(a.id))).toBeNull();
  });
});

describe('deleted targets', () => {
  it('a flow held by an open CR cannot be deleted; the error names the CR', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const flow = await approvedFlow(project.id, a.id);
    const cr = await openCr(project.id, [screen(a.id), { kind: 'flow', targetId: flow.id }]);
    const error = expectError(await deleteFlowCore(admin, { flowId: flow.id }));
    expect(error).toContain(cr.code);
    expect(await prisma.flow.count({ where: { id: flow.id } })).toBe(1);
    // A draft flow outside any CR still deletes.
    const loose = await createTestFlow(project.id);
    expectOk(await deleteFlowCore(admin, { flowId: loose.id }));
  });

  it('a shared spec held by an open CR cannot be deleted; the error names the CR', async () => {
    const project = await createTestProject();
    const shared = await createTestSharedSpec(project.id, { name: 'Orphan rule' });
    const cr = expectOk(await createChangeRequestCore(admin, { projectId: project.id, title: 'T', reason: '', members: [{ kind: 'shared_spec', targetId: shared.id }] }, ui));
    expect(expectError(await deleteSharedSpecCore(admin, shared.id))).toContain(cr.code);
    expect(await prisma.sharedSpec.count({ where: { id: shared.id } })).toBe(1);
  });

  it('a member deleted anyway does not wedge the CR: changed, blocks cancel, skipped by submit / reject / approve', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const flow = await approvedFlow(project.id, a.id);
    const shared = await createTestSharedSpec(project.id, { name: 'Gone rule' });
    const cr = await openCr(project.id, [screen(a.id), { kind: 'flow', targetId: flow.id }]);
    expectOk(await addChangeRequestMembersCore(admin, cr.id, [{ kind: 'shared_spec', targetId: shared.id }], ui));
    // Deleted behind the core's back (the guard above stops the normal paths).
    await prisma.flow.delete({ where: { id: flow.id } });
    await prisma.sharedSpec.delete({ where: { id: shared.id } });

    const dto = expectOk(await getChangeRequestCore(cr.id));
    expect(memberFor(dto, flow.id)).toMatchObject({ status: null, changed: true });
    expect(memberFor(dto, shared.id)).toMatchObject({ status: null, changed: true });
    const cancel = expectError(await cancelChangeRequestCore(admin, cr.id, undefined, ui));
    expect(cancel).toContain(flow.code);
    expect(cancel).toContain('Gone rule');
    expect(expectError(await removeChangeRequestMemberCore(admin, cr.id, memberFor(dto, flow.id).id, ui))).toContain('deleted');

    // The pending shared spec is approved through the expansion first (nothing to reopen).
    expectOk(await approveChangeRequestExpansionCore(admin, cr.id, [memberFor(dto, shared.id).id], ui));
    expect(expectOk(await submitChangeRequestCore(admin, cr.id, ui)).status).toBe('in_review');
    expect(expectOk(await rejectChangeRequestCore(admin, cr.id, { note: 'again' }, ui)).status).toBe('open');
    expectOk(await submitChangeRequestCore(admin, cr.id, ui));
    expect(expectOk(await approveChangeRequestCore(admin, cr.id, ui)).status).toBe('approved');
    expect(await statusOf(a.id)).toBe('approved');
  });
});

describe('list', () => {
  it('computes `changed` only when asked; get always does', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const cr = await openCr(project.id, [screen(a.id)]);
    await editItem(a.nodeId, 'Edited');
    expect(expectOk(await listChangeRequestsCore(project.id))[0].members[0].changed).toBe(false);
    expect(expectOk(await listChangeRequestsCore(project.id, undefined, { withChanged: true }))[0].members[0].changed).toBe(true);
    expect(expectOk(await getChangeRequestCore(cr.id)).members[0].changed).toBe(true);
  });
});

describe('edit text', () => {
  it('changes title and reason; an empty title is refused', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const cr = expectOk(await createChangeRequestCore(admin, { projectId: project.id, title: 'T', reason: '', members: [screen(a.id)] }, ui));
    expectError(await updateChangeRequestTextCore(admin, cr.id, { title: ' ' }, ui));
    expect(expectOk(await updateChangeRequestTextCore(admin, cr.id, { title: 'New title', reason: 'New reason' }, ui))).toMatchObject({
      title: 'New title',
      reason: 'New reason',
    });
    expect((await crEvents(cr.id)).map((e) => e.action)).toEqual(['created', 'text_edited']);
  });
});

describe('agent reopen switch (requireAgentReopenAllowed)', () => {
  const agent = { via: 'agent' as const, requireAgentReopenAllowed: true };
  beforeEach(() => {
    vi.stubEnv('CANONSPEC_LOCAL', '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('approve scope and expansion are refused under the lock while the switch is off: nothing reopened, CR unchanged', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const b = await approvedScreen(project.id, 'B');
    const cr = expectOk(await createChangeRequestCore(admin, { projectId: project.id, title: 't', reason: 'r', members: [screen(a.id)] }, ui));

    expect(expectError(await approveChangeRequestScopeCore(admin, cr.id, 'go', agent))).toMatch(/agents/);
    expect(await statusOf(a.id)).toBe('approved');
    expect((await crRow(cr.id)).status).toBe('proposed');
    expect((await crEvents(cr.id)).map((e) => e.action)).toEqual(['created']);

    await prisma.project.update({ where: { id: project.id }, data: { allowAgentReopen: true } });
    expectOk(await approveChangeRequestScopeCore(admin, cr.id, 'go', agent));
    const added = expectOk(await addChangeRequestMembersCore(admin, cr.id, [screen(b.id)], ui));
    await prisma.project.update({ where: { id: project.id }, data: { allowAgentReopen: false } });

    expect(expectError(await approveChangeRequestExpansionCore(admin, cr.id, [memberFor(added, b.id).id], agent))).toMatch(/agents/);
    expect(await statusOf(b.id)).toBe('approved');
    expect(memberFor(expectOk(await getChangeRequestCore(cr.id)), b.id).pending).toBe(true);
  });

  it('remove: re-approving a reopened member needs the switch (under the lock) and maintainer + editor; a removal that approves nothing needs neither', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'Stays');
    const b = await approvedScreen(project.id, 'Leaves');
    const c = await approvedScreen(project.id, 'Proposed leaves');
    const d = await approvedScreen(project.id, 'Proposed stays');
    const cr = await openCr(project.id, [screen(a.id), screen(b.id)]);
    const memberB = memberFor(expectOk(await getChangeRequestCore(cr.id)), b.id).id;

    // Switch off: refused under the lock, nothing approved, still a member.
    expect(expectError(await removeChangeRequestMemberCore(admin, cr.id, memberB, agent))).toMatch(/agents/);
    expect(await statusOf(b.id)).toBe('draft');
    expect((await openMembershipFor(prisma, screen(b.id)))?.changeRequestId).toBe(cr.id);

    // Switch on, but an editor-only actor: refused, naming the member and the roles.
    await prisma.project.update({ where: { id: project.id }, data: { allowAgentReopen: true } });
    const editorUser = await createTestUser({ role: 'viewer', grantExisting: false });
    await grantProject(editorUser.id, project.id, ['editor']);
    const editorOnly = actorFor(editorUser);
    const roleError = expectError(await removeChangeRequestMemberCore(editorOnly, cr.id, memberB, agent));
    expect(roleError).toContain('Leaves');
    expect(roleError).toContain('maintainer');
    expect(await statusOf(b.id)).toBe('draft');

    // Switch on, maintainer + editor: removed and approved again.
    expectOk(await removeChangeRequestMemberCore(admin, cr.id, memberB, agent));
    expect(await statusOf(b.id)).toBe('approved');
    expect(await openMembershipFor(prisma, screen(b.id))).toBeNull();

    // A proposed CR reopened nothing: an editor-only agent removes a member with the switch off.
    await prisma.project.update({ where: { id: project.id }, data: { allowAgentReopen: false } });
    const proposed = expectOk(await createChangeRequestCore(admin, { projectId: project.id, title: 'p', reason: 'r', members: [screen(c.id), screen(d.id)] }, ui));
    expectOk(await removeChangeRequestMemberCore(editorOnly, proposed.id, memberFor(proposed, c.id).id, agent));
    expect(await statusOf(c.id)).toBe('approved');
    expect(await openMembershipFor(prisma, screen(c.id))).toBeNull();
  });

  it('cancel is refused under the lock while the switch is off; the same call without the option goes through', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const cr = await openCr(project.id, [screen(a.id)]);

    expect(expectError(await cancelChangeRequestCore(admin, cr.id, 'stop', agent))).toMatch(/agents/);
    expect((await crRow(cr.id)).status).toBe('open');
    expect(await statusOf(a.id)).toBe('draft');

    expectOk(await cancelChangeRequestCore(admin, cr.id, 'stop', ui));
    expect((await crRow(cr.id)).status).toBe('cancelled');
  });
});
