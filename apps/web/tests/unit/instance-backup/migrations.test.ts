import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listPublicTables, withClient } from '../../../src/lib/instance-backup/db-checks';
import { BackupError } from '../../../src/lib/instance-backup/errors';
import { applyMigrations } from '../../../src/lib/instance-backup/migrations';
import { SCRATCH_URL, recreateScratchDb, resetScratchSchema } from '../support/scratch-db';

const migrationsDir = path.resolve(__dirname, '..', '..', '..', 'prisma', 'migrations');

async function migrationNames(): Promise<string[]> {
  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

async function fileSha256(name: string): Promise<string> {
  return createHash('sha256').update(await fs.readFile(path.join(migrationsDir, name, 'migration.sql'))).digest('hex');
}

beforeAll(() => recreateScratchDb());
afterAll(() => recreateScratchDb(true));
beforeEach(() => resetScratchSchema());

describe('applyMigrations', () => {
  it('applies only the named migrations in order', async () => {
    const first3 = (await migrationNames()).slice(0, 3);
    await withClient(SCRATCH_URL, (c) => applyMigrations(c, migrationsDir, first3));
    const rows = await withClient(SCRATCH_URL, async (c) =>
      (
        await c.query<{ migration_name: string; checksum: string; applied_steps_count: number; finished: boolean }>(
          `SELECT migration_name, checksum, applied_steps_count, finished_at IS NOT NULL AS finished
           FROM _prisma_migrations ORDER BY started_at, finished_at`,
        )
      ).rows,
    );
    expect(rows).toEqual(
      await Promise.all(
        first3.map(async (name) => ({
          migration_name: name,
          checksum: await fileSha256(name),
          applied_steps_count: 1,
          finished: true,
        })),
      ),
    );
    // The second migration's columns exist; the fourth migration's table does not.
    const tables = await withClient(SCRATCH_URL, listPublicTables);
    expect(tables).toContain('Screen');
    expect(tables).not.toContain('FigmaCredential');
    const screenCols = await withClient(SCRATCH_URL, async (c) =>
      (await c.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Screen'`,
      )).rows.map((r) => r.column_name),
    );
    expect(screenCols).toEqual(expect.arrayContaining(['width', 'height']));
  });

  it('refuses an unknown name and applies nothing', async () => {
    const [first] = await migrationNames();
    for (const bad of ['20990101000000_not_here', '../migrations/' + first]) {
      await expect(
        withClient(SCRATCH_URL, (c) => applyMigrations(c, migrationsDir, [first, bad])),
      ).rejects.toThrow(BackupError);
    }
    expect(await withClient(SCRATCH_URL, listPublicTables)).toEqual([]);
  });
});
