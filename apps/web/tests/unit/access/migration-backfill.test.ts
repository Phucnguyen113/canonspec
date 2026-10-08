// The backfill is what keeps "nobody's access changes on migration day" true. It is plain SQL
// inside migration.sql, so this test reads that file and runs the very same INSERT against
// seeded rows -- a hand-copied statement here could drift from the one that actually shipped.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createTestProject, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const MIGRATIONS = path.resolve(__dirname, '../../../prisma/migrations');

function backfillStatement(): string {
  const dir = readdirSync(MIGRATIONS).find((name) => name.endsWith('_project_member_grant'));
  if (!dir) throw new Error('project_member_grant migration not found');
  const sql = readFileSync(path.join(MIGRATIONS, dir, 'migration.sql'), 'utf8');
  const start = sql.indexOf('INSERT INTO "ProjectMemberGrant"');
  if (start < 0) throw new Error('backfill INSERT not found in migration.sql');
  return sql.slice(start, sql.indexOf(';', start) + 1);
}

describe('ProjectMemberGrant backfill', () => {
  beforeEach(resetUnitTestDb);

  it('gives every editor and reviewer their global role on every project, and admins nothing', async () => {
    const editor = await createTestUser({ role: 'editor', grantExisting: false });
    const reviewer = await createTestUser({ role: 'reviewer', grantExisting: false });
    const admin = await createTestUser({ role: 'admin', grantExisting: false });
    const a = await createTestProject({ grantExisting: false });
    const b = await createTestProject({ grantExisting: false });

    await prisma.$executeRawUnsafe(backfillStatement());

    const rows = await prisma.projectMemberGrant.findMany({ select: { projectId: true, userId: true, roles: true } });
    const key = (r: { projectId: string; userId: string; roles: string[] }) => `${r.projectId}/${r.userId}/${r.roles.join(',')}`;
    expect(rows.map(key).sort()).toEqual(
      [
        `${a.id}/${editor.id}/editor`,
        `${b.id}/${editor.id}/editor`,
        `${a.id}/${reviewer.id}/reviewer`,
        `${b.id}/${reviewer.id}/reviewer`,
      ].sort(),
    );
    expect(rows.some((r) => r.userId === admin.id)).toBe(false);
  });
});
