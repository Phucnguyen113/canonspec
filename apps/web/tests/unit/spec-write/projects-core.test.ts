// Contract tests for projects-core.ts's NEW-contract createProjectCore (2026-08-27-
// mcp-write-tools, phase 2) -- same posture as screens-core.test.ts: no pre-extraction
// baseline, the real UI action is untouched and throws on FormData validation instead.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { CREATE_PROJECT_ERROR, createProjectCore } from '@/lib/spec-write/projects-core';
import { actorFor, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('createProjectCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('creates a project', async () => {
    const user = await createTestUser({ role: 'admin' });
    const result = await createProjectCore(actorFor(user), { name: 'New Project' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    const project = await prisma.project.findUniqueOrThrow({ where: { id: result.data.projectId } });
    expect(project.name).toBe('New Project');
  });

  it('rejects a blank name with the exact validation message', async () => {
    const user = await createTestUser({ role: 'admin' });
    const result = await createProjectCore(actorFor(user), { name: '   ' });
    expect(result).toEqual({ success: false, error: 'Project name is required' });
  });

  it('allows duplicate project names (no uniqueness constraint)', async () => {
    const user = await createTestUser({ role: 'admin' });
    const a = await createProjectCore(actorFor(user), { name: 'Same Name' });
    const b = await createProjectCore(actorFor(user), { name: 'Same Name' });
    expect(a.success).toBe(true);
    expect(b.success).toBe(true);
  });

  describe('spec languages', () => {
    async function create(input: { languages?: string[]; primaryLanguage?: string }) {
      const user = await createTestUser({ role: 'admin' });
      return createProjectCore(actorFor(user), { name: 'Langs', ...input });
    }
    async function stored(result: Awaited<ReturnType<typeof create>>) {
      if (!result.success) throw new Error(result.error);
      return prisma.project.findUniqueOrThrow({ where: { id: result.data.projectId } });
    }

    it('defaults a new project to English only', async () => {
      const project = await stored(await create({}));
      expect(project.languages).toEqual(['en']);
      expect(project.primaryLanguage).toBe('en');
    });

    it('stores the chosen languages in order with the chosen primary', async () => {
      const project = await stored(await create({ languages: ['ja', 'vi'], primaryLanguage: 'vi' }));
      expect(project.languages).toEqual(['ja', 'vi']);
      expect(project.primaryLanguage).toBe('vi');
    });

    it('primary defaults to the first chosen language', async () => {
      const project = await stored(await create({ languages: ['ja', 'en'] }));
      expect(project.languages).toEqual(['ja', 'en']);
      expect(project.primaryLanguage).toBe('ja');
    });

    it('rejects a primary outside the list', async () => {
      expect(await create({ languages: ['en'], primaryLanguage: 'vi' })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.invalidLanguages });
      expect(await prisma.project.count()).toBe(0);
    });

    it('rejects an unknown code', async () => {
      expect(await create({ languages: ['en', 'xx'] })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.invalidLanguages });
      expect(await prisma.project.count()).toBe(0);
    });

    it('rejects duplicate codes', async () => {
      expect(await create({ languages: ['en', 'en'] })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.invalidLanguages });
    });

    it('rejects an empty list', async () => {
      expect(await create({ languages: [] })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.invalidLanguages });
    });
  });
});
