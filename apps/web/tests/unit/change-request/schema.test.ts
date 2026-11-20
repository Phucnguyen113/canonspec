import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createTestProject, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function makeCr(projectId: string, number: number, createdById: string) {
  return prisma.changeRequest.create({
    data: { projectId, number, title: `CR ${number}`, status: 'open', kind: 'explicit', createdById },
  });
}

function member(changeRequestId: string, openLockKey: string | null, addedById: string) {
  return {
    changeRequestId,
    kind: 'screen',
    targetId: 's1',
    targetCode: 'S-1',
    targetName: 'Screen 1',
    openLockKey,
    addedById,
  };
}

describe('ChangeRequestMember schema', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('rejects a second open member row with the same openLockKey', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const a = await makeCr(project.id, 1, user.id);
    const b = await makeCr(project.id, 2, user.id);
    await prisma.changeRequestMember.create({ data: member(a.id, 'screen:s1', user.id) });
    await expect(prisma.changeRequestMember.create({ data: member(b.id, 'screen:s1', user.id) })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows the same target in a closed CR and an open one', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const a = await makeCr(project.id, 1, user.id);
    const b = await makeCr(project.id, 2, user.id);
    await prisma.changeRequestMember.create({ data: member(a.id, null, user.id) });
    await expect(prisma.changeRequestMember.create({ data: member(b.id, 'screen:s1', user.id) })).resolves.toBeTruthy();
  });
});
