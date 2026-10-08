import { beforeEach, describe, expect, it } from 'vitest';
import { loadTeamProjects } from '@/lib/team-projects';
import { createTestProject, createTestTeam, createTestUser, grantProject, grantTeam } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const actor = (u: { id: string; role: string }) => ({ id: u.id, role: u.role, githubLogin: null });

describe('loadTeamProjects', () => {
  beforeEach(resetUnitTestDb);

  it('a member manages and can attach only the projects they maintain', async () => {
    const lead = await createTestUser({ role: 'member', grantExisting: false });
    const team = await createTestTeam({ leadIds: [lead.id] });
    const mine = await createTestProject({ name: 'Mine', grantExisting: false });
    const mineAttached = await createTestProject({ name: 'Mine attached', grantExisting: false });
    const theirs = await createTestProject({ name: 'Theirs attached', grantExisting: false });
    await createTestProject({ name: 'Invisible', grantExisting: false });
    await grantProject(lead.id, mine.id, ['maintainer']);
    await grantProject(lead.id, mineAttached.id, ['maintainer']);
    await grantTeam(mineAttached.id, team.id, ['editor']);
    await grantTeam(theirs.id, team.id, []);

    const view = await loadTeamProjects(actor(lead), team.id);
    expect(view.grants).toEqual([
      { projectId: mineAttached.id, name: 'Mine attached', roles: ['editor'], canManage: true },
      { projectId: theirs.id, name: 'Theirs attached', roles: [], canManage: false },
    ]);
    expect(view.attachable).toEqual([{ id: mine.id, name: 'Mine' }]);
  });

  it('an admin manages every grant and can attach every other project', async () => {
    const admin = await createTestUser({ role: 'admin', grantExisting: false });
    const team = await createTestTeam({});
    const a = await createTestProject({ name: 'A', grantExisting: false });
    const b = await createTestProject({ name: 'B', grantExisting: false });
    await grantTeam(a.id, team.id, ['reviewer']);
    const view = await loadTeamProjects(actor(admin), team.id);
    expect(view.grants).toEqual([{ projectId: a.id, name: 'A', roles: ['reviewer'], canManage: true }]);
    expect(view.attachable).toEqual([{ id: b.id, name: 'B' }]);
  });
});
