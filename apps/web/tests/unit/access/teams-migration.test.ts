import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createTestProject, createTestTeam, createTestUser, grantTeam } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('team tables', () => {
  beforeEach(resetUnitTestDb);

  it('deleting a team removes its memberships and project grants, not the project or users', async () => {
    const lead = await createTestUser({ grantExisting: false });
    const member = await createTestUser({ grantExisting: false });
    const project = await createTestProject({ grantExisting: false });
    const team = await createTestTeam({ leadIds: [lead.id], memberIds: [member.id] });
    await grantTeam(project.id, team.id, ['editor']);

    await prisma.team.delete({ where: { id: team.id } });

    expect(await prisma.teamMember.count()).toBe(0);
    expect(await prisma.projectTeamGrant.count()).toBe(0);
    expect(await prisma.project.count()).toBe(1);
    expect(await prisma.user.count()).toBe(2);
  });

  it('team names are unique', async () => {
    await createTestTeam({ name: 'Design' });
    await expect(createTestTeam({ name: 'Design' })).rejects.toThrow();
  });
});
