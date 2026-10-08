import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { accessibleProjectIds, authorizeFor } from '@/lib/project-access';
import { actorFor, createTestProject, createTestTeam, createTestUser, grantProject, grantTeam } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const sorted = (roles: ReadonlySet<string>) => [...roles].sort();

describe('team grants in project access', () => {
  beforeEach(resetUnitTestDb);

  it('a team member gets the team grant on the project; a non-member gets not-found', async () => {
    const member = await createTestUser({ role: 'member', grantExisting: false });
    const outsider = await createTestUser({ role: 'member', grantExisting: false });
    const project = await createTestProject({ grantExisting: false });
    const team = await createTestTeam({ memberIds: [member.id] });
    await grantTeam(project.id, team.id, []);

    expect(sorted((await authorizeFor(actorFor(member), { projectId: project.id })).roles)).toEqual(['viewer']);
    await expect(authorizeFor(actorFor(outsider), { projectId: project.id })).rejects.toThrow(/not found/);
  });

  it('direct and team grants are unioned', async () => {
    const user = await createTestUser({ role: 'member', grantExisting: false });
    const project = await createTestProject({ grantExisting: false });
    const team = await createTestTeam({ memberIds: [user.id] });
    await grantTeam(project.id, team.id, ['reviewer']);
    await grantProject(user.id, project.id, ['editor']);

    expect(sorted((await authorizeFor(actorFor(user), { projectId: project.id })).roles)).toEqual(['editor', 'reviewer', 'viewer']);
  });

  it('a team grant tampered to maintainer does not grant maintainer', async () => {
    const user = await createTestUser({ role: 'member', grantExisting: false });
    const project = await createTestProject({ grantExisting: false });
    const team = await createTestTeam({ memberIds: [user.id] });
    await prisma.projectTeamGrant.create({ data: { projectId: project.id, teamId: team.id, roles: ['maintainer'] } });

    await expect(authorizeFor(actorFor(user), { projectId: project.id }, ['maintainer'])).rejects.toThrow(/Forbidden/);
  });

  it('removing a member drops team-derived access but keeps direct grants', async () => {
    const user = await createTestUser({ role: 'member', grantExisting: false });
    const viaTeam = await createTestProject({ grantExisting: false });
    const direct = await createTestProject({ grantExisting: false });
    const team = await createTestTeam({ memberIds: [user.id] });
    await grantTeam(viaTeam.id, team.id, ['editor']);
    await grantProject(user.id, direct.id, []);

    expect(((await accessibleProjectIds(actorFor(user))) as string[]).sort()).toEqual([viaTeam.id, direct.id].sort());
    await prisma.teamMember.delete({ where: { teamId_userId: { teamId: team.id, userId: user.id } } });
    expect(await accessibleProjectIds(actorFor(user))).toEqual([direct.id]);
  });

  it('accessibleProjectIds filters by role across both sources', async () => {
    const user = await createTestUser({ role: 'member', grantExisting: false });
    const a = await createTestProject({ grantExisting: false });
    const b = await createTestProject({ grantExisting: false });
    const team = await createTestTeam({ memberIds: [user.id] });
    await grantTeam(a.id, team.id, ['editor']);
    await grantTeam(b.id, team.id, []);
    await grantProject(user.id, b.id, []);

    expect(await accessibleProjectIds(actorFor(user), ['editor'])).toEqual([a.id]);
  });
});
