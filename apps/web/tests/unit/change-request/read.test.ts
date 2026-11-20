// CR read helpers: held-subject annotations and the full detail behind get_change_request.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { createSpecItemCore } from '@/lib/spec-write/spec-items-core';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { createAcCore, updateAcCore } from '@/lib/ac/ac-write-core';
import {
  addChangeRequestMembersCore, approveChangeRequestCore, approveChangeRequestExpansionCore, approveChangeRequestScopeCore, createChangeRequestCore, submitChangeRequestCore,
} from '@/lib/change-request/core';
import { changeRequestAnnotation, changeRequestAnnotations, changeRequestDetail, changeRequestsForTarget } from '@/lib/change-request/read';
import { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

let uploads: string;
beforeAll(async () => {
  uploads = await mkdtemp(path.join(os.tmpdir(), 'cr-read-'));
  process.env.UPLOADS_DIR = uploads;
});
afterAll(async () => {
  delete process.env.UPLOADS_DIR;
  await rm(uploads, { recursive: true, force: true });
});

let admin: ReturnType<typeof actorFor>;
let adminId: string;
beforeEach(async () => {
  await resetUnitTestDb();
  const user = await createTestUser({ role: 'admin' });
  adminId = user.id;
  admin = actorFor(user);
});

const ui = { via: 'ui' as const };
function ok<T>(res: { success: true; data: T } | { success: false; error: string }): T {
  if (!res.success) throw new Error(res.error);
  return res.data;
}

async function approvedScreen(projectId: string, name: string) {
  const screen = await createTestScreen(projectId, { status: 'draft', name });
  const section = await prisma.section.create({ data: { screenId: screen.id, code: 'S1', name: loc('S') as unknown as object, order: 0 } });
  const node = await createTestNode(screen.id, { badgeNumber: 1, sectionId: section.id, anchorStatus: 'confirmed' });
  await prisma.spec.create({ data: { nodeId: node.id, required: false, logic: loc('rule') as unknown as object } });
  expect(await transitionScreenStatusCore(admin, screen.id, 'submit', undefined)).toMatchObject({ success: true });
  expect(await transitionScreenStatusCore(admin, screen.id, 'approve', undefined)).toMatchObject({ success: true });
  return { ...screen, nodeId: node.id };
}

async function openCr(projectId: string, screenId: string) {
  const cr = ok(await createChangeRequestCore(admin, { projectId, title: 'Reword', reason: 'why', members: [{ kind: 'screen', targetId: screenId }] }, ui));
  ok(await approveChangeRequestScopeCore(admin, cr.id, 'go', ui));
  return cr;
}

describe('annotations', () => {
  it('present while the CR is open, absent after approve; batch returns only held ids', async () => {
    const project = await createTestProject();
    const held = await approvedScreen(project.id, 'Held');
    const free = await approvedScreen(project.id, 'Free');
    const cr = await openCr(project.id, held.id);

    expect(await changeRequestAnnotation(prisma, { kind: 'screen', targetId: held.id })).toEqual({ code: 'CR-1', status: 'open', title: 'Reword' });
    expect(await changeRequestAnnotation(prisma, { kind: 'screen', targetId: free.id })).toBeUndefined();
    const batch = await changeRequestAnnotations(prisma, 'screen', [held.id, free.id]);
    expect([...batch.keys()]).toEqual([held.id]);
    expect(await changeRequestAnnotations(prisma, 'screen', [])).toEqual(new Map());

    ok(await submitChangeRequestCore(admin, cr.id, ui));
    expect((await changeRequestAnnotation(prisma, { kind: 'screen', targetId: held.id }))?.status).toBe('in_review');
    ok(await approveChangeRequestCore(admin, cr.id, ui));
    expect(await changeRequestAnnotation(prisma, { kind: 'screen', targetId: held.id })).toBeUndefined();
  });
});

describe('annotations: planned', () => {
  it('planned while the CR is proposed or the member is pending; absent once it is reopened', async () => {
    const project = await createTestProject();
    const a = await approvedScreen(project.id, 'A');
    const b = await approvedScreen(project.id, 'B');
    const cr = ok(await createChangeRequestCore(admin, { projectId: project.id, title: 'Plan', reason: 'why', members: [{ kind: 'screen', targetId: a.id }] }, ui));

    expect(await changeRequestAnnotation(prisma, { kind: 'screen', targetId: a.id })).toEqual({ code: 'CR-1', status: 'proposed', title: 'Plan', planned: true });

    ok(await approveChangeRequestScopeCore(admin, cr.id, 'go', ui));
    const grown = ok(await addChangeRequestMembersCore(admin, cr.id, [{ kind: 'screen', targetId: b.id }], ui));
    const batch = await changeRequestAnnotations(prisma, 'screen', [a.id, b.id]);
    // A was reopened: being changed. B waits for its scope expansion: still approved.
    expect(batch.get(a.id)).toEqual({ code: 'CR-1', status: 'open', title: 'Plan' });
    expect(batch.get(b.id)).toEqual({ code: 'CR-1', status: 'open', title: 'Plan', planned: true });

    ok(await approveChangeRequestExpansionCore(admin, cr.id, [grown.members.find((m) => m.targetId === b.id)!.id], { via: 'ui' }));
    expect(await changeRequestAnnotation(prisma, { kind: 'screen', targetId: b.id })).toEqual({ code: 'CR-1', status: 'open', title: 'Plan' });
  });
});

describe('detail', () => {
  it('lists the changed item and the AC to review; revisedInCr flips after the AC is edited', async () => {
    const project = await createTestProject();
    const screen = await approvedScreen(project.id, 'S');
    const author = { actorId: adminId, via: 'ui' as const };
    ok(await createAcCore(author, screen.id, [{ given: 'g', when: 'w', then: 't', targetIds: [screen.nodeId] }]));
    const cr = await openCr(project.id, screen.id);

    expect(ok(await saveSpecDetailCore(admin, screen.nodeId, { spec: { logic: loc('new rule') } })).valueOf()).toBeTruthy();

    const detail = (await changeRequestDetail(cr.id))!;
    expect(detail).toMatchObject({ code: 'CR-1', createdVia: 'ui' });
    const member = detail.members[0];
    expect(member).toMatchObject({ baseline: 'snapshot', changed: true, status: 'draft' });
    expect(member.screenDiff).toEqual({ added: [], removed: [], changed: ['#1'] });
    expect(detail.acToReview).toEqual([{ screenCode: expect.any(String), acCode: 'AC-1', targetItemCodes: ['#1'], revisedInCr: false }]);
    expect(detail.events.map((e) => e.action)).toEqual(expect.arrayContaining(['created', 'scope_approved']));
    expect(detail.events[0].actorName).not.toBeUndefined();

    const row = await prisma.acceptanceCriterion.findFirstOrThrow({ where: { screenId: screen.id } });
    ok(await updateAcCore(author, row.id, { then: 't2' }, row.updatedAt.toISOString()));
    expect((await changeRequestDetail(cr.id))!.acToReview[0].revisedInCr).toBe(true);
  });

  it('lists an AC whose target was deleted in the CR (targetRemoved), from its pre-CR revision or, with none, by having no target left', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'draft', name: 'S' });
    const section = await prisma.section.create({ data: { screenId: screen.id, code: 'S1', name: loc('S') as unknown as object, order: 0 } });
    const keep = await createTestNode(screen.id, { badgeNumber: 1, sectionId: section.id, anchorStatus: 'confirmed' });
    const gone = await createTestNode(screen.id, { badgeNumber: 2, sectionId: section.id, anchorStatus: 'confirmed' });
    for (const n of [keep, gone]) await prisma.spec.create({ data: { nodeId: n.id, required: false, logic: loc('rule') as unknown as object } });
    expect(await transitionScreenStatusCore(admin, screen.id, 'submit', undefined)).toMatchObject({ success: true });
    expect(await transitionScreenStatusCore(admin, screen.id, 'approve', undefined)).toMatchObject({ success: true });
    const author = { actorId: adminId, via: 'ui' as const };
    ok(await createAcCore(author, screen.id, [
      { given: 'g1', when: 'w', then: 't', targetIds: [gone.id] },
      { given: 'g2', when: 'w', then: 't', targetIds: [gone.id] },
      { given: 'g3', when: 'w', then: 't', targetIds: [keep.id] },
    ]));
    // AC-2 predates AC revisions: nothing records its targets.
    const ac2 = await prisma.acceptanceCriterion.findFirstOrThrow({ where: { screenId: screen.id, number: 2 } });
    await prisma.acRevision.deleteMany({ where: { acId: ac2.id } });
    const cr = await openCr(project.id, screen.id);

    await prisma.node.delete({ where: { id: gone.id } });

    const detail = (await changeRequestDetail(cr.id))!;
    expect(detail.members[0].screenDiff?.removed).toEqual(['#2']);
    expect(detail.acToReview).toEqual([
      { screenCode: screen.screenId, acCode: 'AC-1', targetItemCodes: ['#2'], revisedInCr: false, targetRemoved: true },
      { screenCode: screen.screenId, acCode: 'AC-2', targetItemCodes: [], revisedInCr: false, targetRemoved: true },
    ]);
  });

  it('a backfilled member (baseline null) has baseline none and no screenDiff', async () => {
    const project = await createTestProject();
    const screen = await approvedScreen(project.id, 'S');
    const cr = await openCr(project.id, screen.id);
    await prisma.$executeRaw`UPDATE "ChangeRequestMember" SET baseline = NULL WHERE "changeRequestId" = ${cr.id}`;
    const member = (await changeRequestDetail(cr.id))!.members[0];
    expect(member.baseline).toBe('none');
    expect(member.screenDiff).toBeUndefined();
  });

  it('a deleted target stays listed with status null; unknown CR gives null', async () => {
    const project = await createTestProject();
    const screen = await approvedScreen(project.id, 'S');
    const cr = await openCr(project.id, screen.id);
    await prisma.screen.delete({ where: { id: screen.id } });
    const member = (await changeRequestDetail(cr.id))!.members[0];
    expect(member).toMatchObject({ status: null, changed: true });
    expect(member.screenDiff).toBeUndefined();
    expect(await changeRequestDetail('nope')).toBeNull();
  });
});

describe('closed CR summaries and CRs per object', () => {
  it('closed CR keeps its own screen diff after a later CR edits the same screen', async () => {
    const project = await createTestProject();
    const screen = await approvedScreen(project.id, 'S');
    const cr1 = await openCr(project.id, screen.id);
    const added = ok(await createSpecItemCore(admin, screen.id, { itemName: loc('new'), itemType: 'Text' }));
    ok(await submitChangeRequestCore(admin, cr1.id, { ...ui, acknowledgeIncomplete: true }));
    ok(await approveChangeRequestCore(admin, cr1.id, ui));
    const addedCode = `#${added.node.badgeNumber}`;
    const expected = { added: [addedCode], removed: [], changed: [] };
    expect((await changeRequestDetail(cr1.id))!.members[0].screenDiff).toEqual(expected);

    const cr2 = ok(await createChangeRequestCore(admin, { projectId: project.id, title: 'Two', reason: 'why', members: [{ kind: 'screen', targetId: screen.id }] }, ui));
    ok(await approveChangeRequestScopeCore(admin, cr2.id, 'go', ui));
    expect(ok(await saveSpecDetailCore(admin, screen.nodeId, { spec: { logic: loc('other rule') } })).valueOf()).toBeTruthy();
    expect((await changeRequestDetail(cr2.id))!.members[0].screenDiff).toMatchObject({ changed: ['#1'] });
    expect((await changeRequestDetail(cr1.id))!.members[0].screenDiff).toEqual(expected);
  });

  it('closed CR with no stamped version has an empty screen diff', async () => {
    const project = await createTestProject();
    const screen = await approvedScreen(project.id, 'S');
    const cr = await openCr(project.id, screen.id);
    ok(await submitChangeRequestCore(admin, cr.id, ui));
    ok(await approveChangeRequestCore(admin, cr.id, ui));
    expect((await changeRequestDetail(cr.id))!.members[0].screenDiff).toEqual({ added: [], removed: [], changed: [] });
  });

  it('changeRequestsForTarget lists every CR the screen was in, newest first, including closed ones; nothing for an untouched screen', async () => {
    const project = await createTestProject();
    const screen = await approvedScreen(project.id, 'S');
    const other = await approvedScreen(project.id, 'Other');
    const cr1 = await openCr(project.id, screen.id);
    ok(await submitChangeRequestCore(admin, cr1.id, ui));
    ok(await approveChangeRequestCore(admin, cr1.id, ui));
    await openCr(project.id, screen.id);
    expect(await changeRequestsForTarget('screen', screen.id)).toEqual([
      { number: 2, code: 'CR-2', title: 'Reword', status: 'open' },
      { number: 1, code: 'CR-1', title: 'Reword', status: 'approved' },
    ]);
    expect(await changeRequestsForTarget('screen', other.id)).toEqual([]);
  });
});
