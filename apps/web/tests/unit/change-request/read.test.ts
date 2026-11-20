// CR read helpers: held-subject annotations and the full detail behind get_change_request.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { createAcCore, updateAcCore } from '@/lib/ac/ac-write-core';
import { approveChangeRequestCore, approveChangeRequestScopeCore, createChangeRequestCore, submitChangeRequestCore } from '@/lib/change-request/core';
import { changeRequestAnnotation, changeRequestAnnotations, changeRequestDetail } from '@/lib/change-request/read';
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
