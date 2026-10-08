import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { CREATE_PROJECT_ERROR, createProjectCore } from '@/lib/spec-write/projects-core';
import { actorFor, createTestTeam, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('project creation rule', () => {
  beforeEach(resetUnitTestDb);

  it('a plain member cannot create a project', async () => {
    const member = await createTestUser({ role: 'member', grantExisting: false });
    expect(await createProjectCore(actorFor(member), { name: 'X' })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.notAllowed });
    expect(await prisma.project.count()).toBe(0);
  });

  it('a lead of one team creates for it automatically: team viewer + creator editor/maintainer', async () => {
    const lead = await createTestUser({ role: 'member', grantExisting: false });
    const team = await createTestTeam({ leadIds: [lead.id] });
    const result = await createProjectCore(actorFor(lead), { name: 'X' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(await prisma.projectTeamGrant.findMany({ where: { projectId: result.data.projectId }, select: { teamId: true, roles: true } })).toEqual([{ teamId: team.id, roles: [] }]);
    expect((await prisma.projectMemberGrant.findUniqueOrThrow({ where: { projectId_userId: { projectId: result.data.projectId, userId: lead.id } } })).roles).toEqual(['editor', 'maintainer']);
  });

  it('a lead of two teams must choose, and only a team they lead', async () => {
    const lead = await createTestUser({ role: 'member', grantExisting: false });
    const a = await createTestTeam({ leadIds: [lead.id] });
    await createTestTeam({ leadIds: [lead.id] });
    const notLed = await createTestTeam({ memberIds: [lead.id] });
    expect(await createProjectCore(actorFor(lead), { name: 'X' })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.chooseTeam });
    expect(await createProjectCore(actorFor(lead), { name: 'X', teamId: notLed.id })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.notYourTeam });
    expect(await prisma.project.count()).toBe(0);
    expect((await createProjectCore(actorFor(lead), { name: 'X', teamId: a.id })).success).toBe(true);
  });

  it('an admin creates with or without a team; an unknown team is refused', async () => {
    const admin = await createTestUser({ role: 'admin' });
    const team = await createTestTeam();
    expect((await createProjectCore(actorFor(admin), { name: 'Solo' })).success).toBe(true);
    expect((await createProjectCore(actorFor(admin), { name: 'Team', teamId: team.id })).success).toBe(true);
    expect(await createProjectCore(actorFor(admin), { name: 'Bad', teamId: 'nope' })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.unknownTeam });
    expect(await prisma.projectTeamGrant.count()).toBe(1);
  });

  // The actor was resolved from a session or API key before this call; a deactivation can land
  // in between. The creator grant must not be written to a deactivated row.
  it('a deactivated actor (admin or lead) cannot create a project, and nothing is left behind', async () => {
    const admin = await createTestUser({ role: 'admin', grantExisting: false });
    const lead = await createTestUser({ role: 'member', grantExisting: false });
    await createTestTeam({ leadIds: [lead.id] });
    await prisma.user.updateMany({ where: { id: { in: [admin.id, lead.id] } }, data: { deactivatedAt: new Date() } });
    expect(await createProjectCore(actorFor(admin), { name: 'X' })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.notAllowed });
    expect(await createProjectCore(actorFor(lead), { name: 'X' })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.notAllowed });
    expect(await prisma.project.count()).toBe(0);
    expect(await prisma.projectMemberGrant.count()).toBe(0);
    expect(await prisma.projectTeamGrant.count()).toBe(0);
  });
});
