// Contract tests for projects-core.ts's NEW-contract createProjectCore (2026-08-27-
// mcp-write-tools, phase 2) -- same posture as screens-core.test.ts: no pre-extraction
// baseline, the real UI action is untouched and throws on FormData validation instead.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createProjectCore } from '@/lib/spec-write/projects-core';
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
});
