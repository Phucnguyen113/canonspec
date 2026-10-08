import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/auth-guard')>();
  const current = async () => {
    if (!sessionRef.current) throw new Error('test session not set');
    return sessionRef.current;
  };
  return {
    ...original,
    requireSession: current,
    getOptionalSession: async () => sessionRef.current,
    requireRole: async (allowed: string[]) => {
      const user = await current();
      if (user.role !== 'admin' && !allowed.includes(user.role)) throw new original.ForbiddenError();
      return user;
    },
  };
});

const teams = await import('@/lib/actions/teams');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { prisma } = await import('@/lib/prisma');

// Stable codes (the team UI maps them to translated labels), not sentences.
const FORBIDDEN = 'forbidden';
const NOT_FOUND = 'not-found';
const as = (user: { id: string; role: string }) => {
  sessionRef.current = { id: user.id, role: user.role, githubLogin: null };
};

describe('team management', () => {
  beforeEach(resetUnitTestDb);

  it('only an admin creates, renames and deletes teams', async () => {
    const admin = await f.createTestUser({ role: 'admin' });
    const member = await f.createTestUser({ role: 'member', grantExisting: false });
    as(member);
    await expect(teams.createTeam('Design')).rejects.toThrow(/Forbidden/);
    as(admin);
    const created = await teams.createTeam('  Design  ');
    expect(created).toEqual({ success: true, data: { id: expect.any(String), name: 'Design' } });
    expect(await teams.createTeam('Design')).toEqual({ success: false, error: 'name-taken' });
    expect(await teams.createTeam('   ')).toEqual({ success: false, error: 'name-required' });
    if (!created.success) return;
    expect((await teams.renameTeam(created.data.id, 'UX')).success).toBe(true);
    const lead = await f.createTestUser({ role: 'member', grantExisting: false });
    await prisma.teamMember.create({ data: { teamId: created.data.id, userId: lead.id, isLead: true } });
    as(lead);
    expect(await teams.renameTeam(created.data.id, 'Nope')).toEqual({ success: false, error: FORBIDDEN });
    expect(await teams.deleteTeam(created.data.id)).toEqual({ success: false, error: FORBIDDEN });
    as(admin);
    expect(await teams.deleteTeam(created.data.id)).toEqual({ success: true, data: { id: created.data.id } });
  });

  it('a lead adds and removes plain members of their own team', async () => {
    const lead = await f.createTestUser({ role: 'member', grantExisting: false });
    const other = await f.createTestUser({ role: 'member', name: 'O', grantExisting: false });
    const team = await f.createTestTeam({ leadIds: [lead.id] });
    as(lead);
    expect(await teams.addTeamMember(team.id, other.id)).toEqual({ success: true, data: { userId: other.id, name: 'O', githubLogin: null, isLead: false } });
    expect(await teams.removeTeamMember(team.id, other.id)).toEqual({ success: true, data: { userId: other.id } });
    expect(await teams.addTeamMember(team.id, 'nobody')).toEqual({ success: false, error: 'unknown-user' });
  });

  it('a lead cannot remove another lead (or themselves); an admin can', async () => {
    const lead = await f.createTestUser({ role: 'member', grantExisting: false });
    const coLead = await f.createTestUser({ role: 'member', grantExisting: false });
    const admin = await f.createTestUser({ role: 'admin' });
    const team = await f.createTestTeam({ leadIds: [lead.id, coLead.id] });
    as(lead);
    expect(await teams.removeTeamMember(team.id, coLead.id)).toEqual({ success: false, error: 'lead-removal' });
    expect(await teams.removeTeamMember(team.id, lead.id)).toEqual({ success: false, error: 'lead-removal' });
    as(admin);
    expect((await teams.removeTeamMember(team.id, coLead.id)).success).toBe(true);
  });

  it('a lead removing a lead leaves the row in place (the delete itself filters isLead)', async () => {
    const lead = await f.createTestUser({ role: 'member', grantExisting: false });
    const coLead = await f.createTestUser({ role: 'member', grantExisting: false });
    const team = await f.createTestTeam({ leadIds: [lead.id, coLead.id] });
    as(lead);
    expect(await teams.removeTeamMember(team.id, coLead.id)).toEqual({ success: false, error: 'lead-removal' });
    expect(await prisma.teamMember.count({ where: { teamId: team.id, userId: coLead.id } })).toBe(1);
    // Removing a user who is not a member at all stays a no-op success.
    const stranger = await f.createTestUser({ role: 'member', grantExisting: false });
    expect(await teams.removeTeamMember(team.id, stranger.id)).toEqual({ success: true, data: { userId: stranger.id } });
  });

  it('a plain member is forbidden to manage; a non-member gets not-found like an unknown team', async () => {
    const member = await f.createTestUser({ role: 'member', grantExisting: false });
    const outsider = await f.createTestUser({ role: 'member', grantExisting: false });
    const someone = await f.createTestUser({ role: 'member', grantExisting: false });
    const team = await f.createTestTeam({ memberIds: [member.id] });
    as(member);
    expect(await teams.addTeamMember(team.id, someone.id)).toEqual({ success: false, error: FORBIDDEN });
    as(outsider);
    expect(await teams.addTeamMember(team.id, someone.id)).toEqual({ success: false, error: NOT_FOUND });
    expect(await teams.addTeamMember('no-such-team', someone.id)).toEqual({ success: false, error: NOT_FOUND });
  });

  it('only an admin sets a lead; setting a lead on a non-member adds them', async () => {
    const lead = await f.createTestUser({ role: 'member', grantExisting: false });
    const other = await f.createTestUser({ role: 'member', grantExisting: false });
    const admin = await f.createTestUser({ role: 'admin' });
    const team = await f.createTestTeam({ leadIds: [lead.id] });
    as(lead);
    expect(await teams.setTeamLead(team.id, other.id, true)).toEqual({ success: false, error: FORBIDDEN });
    as(admin);
    expect((await teams.setTeamLead(team.id, other.id, true)).success).toBe(true);
    expect((await prisma.teamMember.findUniqueOrThrow({ where: { teamId_userId: { teamId: team.id, userId: other.id } } })).isLead).toBe(true);
    expect((await teams.setTeamLead(team.id, other.id, false)).success).toBe(true);
    expect((await prisma.teamMember.findUniqueOrThrow({ where: { teamId_userId: { teamId: team.id, userId: other.id } } })).isLead).toBe(false);
  });
});
