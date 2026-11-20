import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { loadChangeRequestList } from '@/lib/change-request/page-data';
import { createTestProject, createTestUser } from '../support/fixtures';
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
