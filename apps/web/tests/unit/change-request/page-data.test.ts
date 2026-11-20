import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { loadChangeRequestList, loadChangeRequestPage } from '@/lib/change-request/page-data';
import { createTestProject, createTestUser, createTestScreen, createTestSharedSpec, createTestFlow } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

beforeEach(async () => {
  await resetUnitTestDb();
});

async function makeCr(projectId: string, createdById: string, number: number, status: string, members = 0, createdAt = new Date()) {
  const cr = await prisma.changeRequest.create({
    data: { projectId, number, title: `T${number}`, status, kind: 'explicit', createdById, createdAt },
  });
  for (let i = 0; i < members; i++) {
    await prisma.changeRequestMember.create({
      data: { changeRequestId: cr.id, kind: 'shared_spec', targetId: `t${number}-${i}`, targetName: 'n', targetCode: 'CS-0' + i, addedById: createdById },
    });
  }
  return cr;
}

describe('loadChangeRequestList', () => {
  it('newest first, status filter, member count and creator name, other project absent', async () => {
    const project = await createTestProject();
    const other = await createTestProject({ name: 'Other' });
    const ann = await createTestUser({ name: 'Ann' });
    await makeCr(project.id, ann.id, 1, 'open', 2);
    await makeCr(project.id, ann.id, 2, 'approved', 1);
    await makeCr(other.id, ann.id, 1, 'open', 1);

    const all = await loadChangeRequestList(project.id);
    expect(all.map((r) => r.number)).toEqual([2, 1]);
    expect(all[1]).toMatchObject({ number: 1, code: 'CR-1', title: 'T1', status: 'open', kind: 'explicit', memberCount: 2, createdByName: 'Ann' });
    expect(typeof all[0].createdAt).toBe('string');

    const open = await loadChangeRequestList(project.id, 'open');
    expect(open.map((r) => r.number)).toEqual([1]);
    expect(await loadChangeRequestList(project.id, 'cancelled')).toEqual([]);
  });
});

describe('loadChangeRequestPage', () => {
  it('null for another project\'s number, for "CR-3", "0", "abc"', async () => {
    const project = await createTestProject();
    const other = await createTestProject({ name: 'Other' });
    const ann = await createTestUser({ name: 'Ann' });
    await makeCr(project.id, ann.id, 3, 'open');
    expect(await loadChangeRequestPage(project.id, '3')).not.toBeNull();
    expect(await loadChangeRequestPage(other.id, '3')).toBeNull();
    for (const bad of ['CR-3', '0', 'abc', '03', '', '3x', '-3']) expect(await loadChangeRequestPage(project.id, bad)).toBeNull();
    expect(await loadChangeRequestPage(project.id, '4')).toBeNull();
  });

  it('empty reason reads "Reopened CR-n"; backfilled CR flagged; deleted member has no href', async () => {
    const project = await createTestProject();
    const ann = await createTestUser({ name: 'Ann' });
    const cr = await makeCr(project.id, ann.id, 5, 'open');
    await prisma.changeRequestEvent.create({ data: { changeRequestId: cr.id, action: 'created', data: { backfill: true }, actorId: ann.id, via: 'web' } });
    const screen = await createTestScreen(project.id);
    const flow = await createTestFlow(project.id);
    const spec = await createTestSharedSpec(project.id);
    const add = (kind: string, targetId: string, targetCode: string) =>
      prisma.changeRequestMember.create({ data: { changeRequestId: cr.id, kind, targetId, targetName: 'n', targetCode, addedById: ann.id } });
    const ms = await add('screen', screen.id, 'S1');
    const mf = await add('flow', flow.id, 'F1');
    const mo = await add('overview', 'ov-gone', 'OV');
    const mp = await add('shared_spec', spec.id, 'CS-1');
    const mg = await add('shared_spec', 'gone', 'CS-9');

    const page = await loadChangeRequestPage(project.id, '5');
    expect(page).not.toBeNull();
    expect(page!.displayReason).toBe('Reopened CR-5');
    expect(page!.isBackfill).toBe(true);
    const p = `/projects/${project.id}`;
    expect(page!.memberHrefs[ms.id]).toBe(`${p}/screens/${screen.id}/view`);
    expect(page!.memberHrefs[mf.id]).toBe(`${p}/flows/${flow.id}`);
    expect(page!.memberHrefs[mp.id]).toBe(`${p}/shared-specs`);
    expect(page!.memberHrefs[mo.id]).toBeNull();
    expect(page!.memberHrefs[mg.id]).toBeNull();

    await prisma.changeRequest.update({ where: { id: cr.id }, data: { reason: 'Because' } });
    const again = await loadChangeRequestPage(project.id, '5');
    expect(again!.displayReason).toBe('Because');
  });

  it('a CR without a backfill event is not flagged', async () => {
    const project = await createTestProject();
    const ann = await createTestUser();
    await makeCr(project.id, ann.id, 1, 'open');
    expect((await loadChangeRequestPage(project.id, '1'))!.isBackfill).toBe(false);
  });
});
