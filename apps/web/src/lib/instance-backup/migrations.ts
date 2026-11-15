// Applies a chosen list of Prisma migrations, in order, recording each in _prisma_migrations
// exactly as apps/cli/lib/migrate.mjs does, so `prisma migrate deploy` (or the CLI's runner)
// later sees them as applied. Restoring a format 2 backup uses it to recreate the backup's
// schema before loading its rows.
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Client } from './db-checks';
import { BackupError } from './errors';

// Same DDL as apps/cli/lib/migrate.mjs (Prisma's own bookkeeping table).
const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id" VARCHAR(36) PRIMARY KEY NOT NULL,
  "checksum" VARCHAR(64) NOT NULL,
  "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL,
  "logs" TEXT,
  "rolled_back_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0
)`;

async function readMigration(migrationsDir: string, name: string): Promise<Buffer> {
  // Names come from a backup manifest: only a plain directory name may pick a file.
  const plain = name !== '' && name !== '.' && name !== '..' && path.basename(name) === name && !name.includes('\\');
  const sql = plain ? await fs.readFile(path.join(migrationsDir, name, 'migration.sql')).catch(() => null) : null;
  if (!sql) {
    throw new BackupError(
      `Migration ${JSON.stringify(name)} is not in ${migrationsDir}: this code does not have it. Update to the Screen-Spec release that made the backup (or newer), then retry.`,
    );
  }
  return sql;
}

export async function applyMigrations(client: Client, migrationsDir: string, names: string[]): Promise<void> {
  // Read every file first so an unknown name applies nothing.
  const files: [string, Buffer][] = [];
  for (const name of names) files.push([name, await readMigration(migrationsDir, name)]);

  await client.query(CREATE_TABLE);
  for (const [name, sql] of files) {
    const checksum = createHash('sha256').update(sql).digest('hex');
    await client.query('BEGIN');
    try {
      const started = new Date();
      await client.query(sql.toString('utf8'));
      await client.query(
        `INSERT INTO "_prisma_migrations"
           (id, checksum, migration_name, started_at, finished_at, applied_steps_count)
         VALUES ($1, $2, $3, $4, now(), 1)`,
        [randomUUID(), checksum, name, started],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      const msg = err instanceof Error ? err.message : String(err);
      throw new BackupError(
        `Applying migration ${name} failed: ${msg}. Migrations before it stay applied; reset the database and retry.`,
      );
    }
  }
}
