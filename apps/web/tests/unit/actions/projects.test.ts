// The create-project form posts its spec languages as repeated hidden inputs. The action is the
// only place that turns FormData into the core's input, so an older form (or one posted before
// the language field hydrated) that sends no language fields must still land on the default.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => {
    if (!actorRef.current) throw new Error('test actor not set');
    return actorRef.current;
  },
}));

const { prisma } = await import('@/lib/prisma');
const { createProject } = await import('@/lib/actions/projects');
const { CREATE_PROJECT_ERROR } = await import('@/lib/spec-write/projects-core');
const { actorFor, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

function form(entries: [string, string][]): FormData {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
}

async function onlyProject() {
  const projects = await prisma.project.findMany();
  expect(projects).toHaveLength(1);
  return projects[0];
}

describe('createProject action', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    actorRef.current = actorFor(await createTestUser({ role: 'admin' }));
  });

  it('createProject with no language fields gets the English default', async () => {
    await createProject(form([['name', 'Plain']]));
    const project = await onlyProject();
    expect(project.languages).toEqual(['en']);
    expect(project.primaryLanguage).toBe('en');
  });

  it('createProject passes chosen languages and primary through', async () => {
    await createProject(form([['name', 'Chosen'], ['languages', 'ja'], ['languages', 'vi'], ['primaryLanguage', 'vi']]));
    const project = await onlyProject();
    expect(project.languages).toEqual(['ja', 'vi']);
    expect(project.primaryLanguage).toBe('vi');
  });

  it('createProject surfaces an invalid language choice as an error', async () => {
    await expect(createProject(form([['name', 'Bad'], ['languages', 'en'], ['primaryLanguage', 'vi']]))).rejects.toThrow(CREATE_PROJECT_ERROR.invalidLanguages);
    expect(await prisma.project.count()).toBe(0);
  });
});
