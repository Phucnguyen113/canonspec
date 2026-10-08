// Safety-check queries against the instance database. Plain `pg` so these run under tsx
// without the app's Prisma client (and without `server-only`).
import pg from 'pg';
import { parseDatabaseUrl } from './pg-tools';

export type Client = pg.Client;

export async function withClient<T>(url: string, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: parseDatabaseUrl(url).cleanUrl });
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function serverVersion(c: Client): Promise<{ major: number; full: string }> {
  const { rows } = await c.query<{ num: string; full: string }>(
    `SELECT current_setting('server_version_num') AS num, current_setting('server_version') AS full`,
  );
  return { major: Math.floor(Number(rows[0].num) / 10000), full: rows[0].full };
}

export async function otherConnectionCount(c: Client): Promise<number> {
  const { rows } = await c.query<{ n: string }>(
    `SELECT count(*) AS n FROM pg_stat_activity
     WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'`,
  );
  return Number(rows[0].n);
}

export async function listPublicTables(c: Client): Promise<string[]> {
  const { rows } = await c.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  return rows.map((r) => r.table_name);
}

// Runs fn inside one read-only REPEATABLE READ transaction so every query sees the same snapshot.
async function inSnapshot<T>(c: Client, fn: () => Promise<T>): Promise<T> {
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const result = await fn();
    await c.query('COMMIT');
    return result;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

async function readRowCounts(c: Client): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const name of await listPublicTables(c)) {
    if (name === '_prisma_migrations') continue;
    const { rows } = await c.query<{ n: string }>(`SELECT count(*) AS n FROM ${c.escapeIdentifier(name)}`);
    counts[name] = Number(rows[0].n);
  }
  return counts;
}

/** Row counts per public table (excluding _prisma_migrations) from one consistent snapshot. */
export async function countRows(c: Client): Promise<Record<string, number>> {
  return inSnapshot(c, () => readRowCounts(c));
}

export async function appliedMigrations(c: Client): Promise<string[]> {
  const { rows } = await c.query<{ migration_name: string }>(
    `SELECT migration_name FROM _prisma_migrations
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY finished_at, migration_name`,
  );
  return rows.map((r) => r.migration_name);
}

/** Applied migrations and row counts read from the same snapshot (spec export step 4). */
export async function snapshotStats(
  c: Client,
): Promise<{ migrations: string[]; rowCounts: Record<string, number> }> {
  return inSnapshot(c, async () => ({ migrations: await appliedMigrations(c), rowCounts: await readRowCounts(c) }));
}

export async function resetPublicSchema(c: Client): Promise<void> {
  await c.query('DROP SCHEMA public CASCADE');
  await c.query('CREATE SCHEMA public');
}

export async function listDesigns(c: Client): Promise<{ id: string; screenId: string }[]> {
  const { rows } = await c.query<{ id: string; screenId: string }>(
    `SELECT "id", "screenId" FROM "Design" ORDER BY "id"`,
  );
  return rows;
}
