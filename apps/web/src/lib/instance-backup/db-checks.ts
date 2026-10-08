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

/** Row counts per public table (excluding _prisma_migrations) from one consistent snapshot. */
export async function countRows(c: Client): Promise<Record<string, number>> {
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const counts: Record<string, number> = {};
    for (const name of await listPublicTables(c)) {
      if (name === '_prisma_migrations') continue;
      const { rows } = await c.query<{ n: string }>(`SELECT count(*) AS n FROM ${c.escapeIdentifier(name)}`);
      counts[name] = Number(rows[0].n);
    }
    await c.query('COMMIT');
    return counts;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

export async function appliedMigrations(c: Client): Promise<string[]> {
  const { rows } = await c.query<{ migration_name: string }>(
    `SELECT migration_name FROM _prisma_migrations
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY finished_at, migration_name`,
  );
  return rows.map((r) => r.migration_name);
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
