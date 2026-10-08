import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { authorizeFor } from '@/lib/project-access';
import { CREATE_PROJECT_ERROR, createProjectCore } from '@/lib/spec-write/projects-core';
import { actorFor, createTestProject, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const MIGRATIONS = path.resolve(__dirname, '../../../prisma/migrations');

function collapseStatement(): string {
  const dir = readdirSync(MIGRATIONS).find((name) => name.endsWith('_collapse_global_roles'));
  if (!dir) throw new Error('collapse_global_roles migration not found');
  const sql = readFileSync(path.join(MIGRATIONS, dir, 'migration.sql'), 'utf8');
  const start = sql.indexOf('UPDATE "User"');
  if (start < 0) throw new Error('UPDATE "User" not found in migration.sql');
  return sql.slice(start, sql.indexOf(';', start) + 1);
}

describe('collapse_global_roles migration', () => {
  beforeEach(resetUnitTestDb);

  it('turns editor and reviewer into member and leaves admin alone', async () => {
    await createTestUser({ role: 'editor', grantExisting: false });
    await createTestUser({ role: 'reviewer', grantExisting: false });
    await createTestUser({ role: 'admin' });
    await prisma.$executeRawUnsafe(collapseStatement());
    const roles = (await prisma.user.findMany({ select: { role: true } })).map((u) => u.role).sort();
    expect(roles).toEqual(['admin', 'member', 'member']);
  });

  it('a former editor keeps project access and cannot create', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const project = await createTestProject(); // fixture grants the editor its phase-1 role
    await prisma.$executeRawUnsafe(collapseStatement());
    const after = actorFor(await prisma.user.findUniqueOrThrow({ where: { id: editor.id } }));
    expect(after.role).toBe('member');
    expect([...(await authorizeFor(after, { projectId: project.id }, ['editor'])).roles].sort()).toEqual(['editor', 'viewer']);
    expect(await createProjectCore(after, { name: 'X' })).toEqual({ success: false, error: CREATE_PROJECT_ERROR.notAllowed });
  });

  it('the schema default for a new user is member', async () => {
    const user = await prisma.user.create({ data: { name: 'Fresh' } });
    expect(user.role).toBe('member');
  });
});
