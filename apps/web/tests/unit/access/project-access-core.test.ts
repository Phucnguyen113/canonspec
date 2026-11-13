import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { loadProjectAccessFor } from '@/lib/project-access-core';
import { getProjectAccess } from '@/lib/project-access';
import { actorFor, createTestProject, createTestTeam, createTestUser, grantProject, grantTeam } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

// The core must answer exactly what getProjectAccess (the app's cached wrapper) answers.
async function both(user: { id: string; role: string }, projectId: string) {
  const viaCore = await loadProjectAccessFor(prisma, user.id, user.role, projectId);
  const viaApp = await getProjectAccess(actorFor(user), projectId);
  expect(viaCore).toEqual(viaApp);
  return viaCore ? [...viaCore.roles].sort() : null;
}

describe('loadProjectAccessFor', () => {
  beforeEach(resetUnitTestDb);

  it.each([
    ['viewer', [], ['viewer']],
    ['editor', ['editor'], ['editor', 'viewer']],
    ['reviewer', ['reviewer'], ['reviewer', 'viewer']],
  ])('direct grant: %s', async (_name, grant, expected) => {
    const user = await createTestUser({ role: 'member', grantExisting: false });
    const project = await createTestProject({ grantExisting: false });
    await grantProject(user.id, project.id, grant);
    expect(await both(user, project.id)).toEqual(expected);
  });

  it('non-member gets null', async () => {
    const user = await createTestUser({ role: 'member', grantExisting: false });
    const project = await createTestProject({ grantExisting: false });
    expect(await both(user, project.id)).toBeNull();
  });

  it('global admin gets roles without any grant', async () => {
    const admin = await createTestUser({ role: 'admin', grantExisting: false });
    const project = await createTestProject({ grantExisting: false });
    expect(await both(admin, project.id)).not.toBeNull();
  });

  it('team grant is unioned with a direct grant', async () => {
    const user = await createTestUser({ role: 'member', grantExisting: false });
    const project = await createTestProject({ grantExisting: false });
    const team = await createTestTeam({ memberIds: [user.id] });
    await grantTeam(project.id, team.id, ['reviewer']);
    expect(await both(user, project.id)).toEqual(['reviewer', 'viewer']);
    await grantProject(user.id, project.id, ['editor']);
    expect(await both(user, project.id)).toEqual(['editor', 'reviewer', 'viewer']);
  });
});
