import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

export class NewerDatabaseError extends Error {
  constructor() {
    super('This data was created by a newer screen-spec. Run: screen-spec upgrade');
    this.name = 'NewerDatabaseError';
  }
}

// Same DDL Prisma creates for its bookkeeping table.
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

function listMigrations(dir) {
  return readdirSync(dir)
    .filter((n) => statSync(join(dir, n)).isDirectory() && existsSync(join(dir, n, 'migration.sql')))
    .sort();
}

export async function migrate(databaseUrl, migrationsDir) {
  const names = listMigrations(migrationsDir);
  // ssl: false wins over a PGSSLMODE in the launcher's environment (the server is on loopback).
  const client = new pg.Client({ connectionString: databaseUrl, ssl: false });
  await client.connect();
  try {
    await client.query(CREATE_TABLE);
    const { rows } = await client.query(
      'SELECT migration_name FROM "_prisma_migrations" WHERE rolled_back_at IS NULL',
    );
    const recorded = new Set(rows.map((r) => r.migration_name));
    const known = new Set(names);
    if ([...recorded].some((n) => !known.has(n))) throw new NewerDatabaseError();

    const applied = [];
    for (const name of names) {
      if (recorded.has(name)) continue;
      const sql = readFileSync(join(migrationsDir, name, 'migration.sql'));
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
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      }
      applied.push(name);
    }
    return { applied };
  } finally {
    await client.end();
  }
}
