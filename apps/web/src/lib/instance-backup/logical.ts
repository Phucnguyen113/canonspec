// Backup format 2's data: every public table (except _prisma_migrations) as COPY text with its
// column list, all read in one snapshot. No pg_dump/pg_restore, so it moves between Postgres
// majors (embedded 18 and compose 17) in either direction.
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import { from as copyFrom, to as copyTo } from 'pg-copy-streams';
import { sha256File } from './archive';
import { appliedMigrations, listPublicTables, type Client } from './db-checks';
import { BackupError } from './errors';
import type { TableEntry } from './manifest';

const MIGRATIONS_TABLE = '_prisma_migrations';

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

async function tableColumns(client: Client, table: string): Promise<string[]> {
  const { rows } = await client.query<{ attname: string }>(
    `SELECT a.attname FROM pg_attribute a
     JOIN pg_class c ON c.oid = a.attrelid
     WHERE c.relnamespace = 'public'::regnamespace AND c.relname = $1 AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attnum`,
    [table],
  );
  return rows.map((r) => r.attname);
}

/** Writes dataDir/<table>.copy for every table from one REPEATABLE READ snapshot. */
export async function dumpTables(
  client: Client,
  dataDir: string,
): Promise<{ migrations: string[]; tables: TableEntry[] }> {
  await fs.mkdir(dataDir, { recursive: true });
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const migrations = await appliedMigrations(client);
    const names = (await listPublicTables(client)).filter((t) => t !== MIGRATIONS_TABLE).sort();
    const tables: TableEntry[] = [];
    for (const name of names) {
      const columns = await tableColumns(client, name);
      const file = path.join(dataDir, `${name}.copy`);
      await pipeline(
        client.query(copyTo(`COPY ${ident(name)} (${columns.map(ident).join(', ')}) TO STDOUT`)),
        // Owner-only: the rows include login and OAuth tokens.
        createWriteStream(file, { mode: 0o600 }),
      );
      const { rows } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${ident(name)}`);
      tables.push({ name, columns, rows: Number(rows[0].n), file: `data/${name}.copy`, ...(await sha256File(file)) });
    }
    await client.query('COMMIT');
    return { migrations, tables };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

// Postgres error text without row data: class 22 (data exception) messages quote the bad value,
// and detail/where carry key values, so those are reduced to the SQLSTATE and column. The COPY
// line number is safe and says where to look.
function describeError(err: unknown): string {
  if (!(err instanceof pg.DatabaseError)) return err instanceof Error ? err.message : String(err);
  const line = /\bline (\d+)\b/.exec(err.where ?? '')?.[1];
  const column = /\bcolumn ([^:]+):/.exec(err.where ?? '')?.[1] ?? err.column;
  const what = err.code?.startsWith('22') ? 'a value does not fit its column type' : err.message;
  const where = [line && `line ${line}`, column && `column ${column}`].filter(Boolean).join(', ');
  return `${what} (SQLSTATE ${err.code}${where ? `, ${where}` : ''})`;
}

/**
 * Loads the dumped tables into a database whose schema already matches the backup, in one
 * transaction: foreign keys are dropped, every table is copied in by column name, and the keys
 * are re-added (which checks every row). Any failure rolls everything back.
 */
export async function loadTables(client: Client, dataDir: string, tables: TableEntry[]): Promise<void> {
  let doing = 'reading the foreign keys';
  await client.query('BEGIN');
  try {
    const { rows: fks } = await client.query<{ table: string; name: string; def: string }>(
      `SELECT c.relname AS table, k.conname AS name, pg_get_constraintdef(k.oid) AS def
       FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
       WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace
       ORDER BY c.relname, k.conname`,
    );
    doing = 'dropping the foreign keys';
    for (const fk of fks) await client.query(`ALTER TABLE ${ident(fk.table)} DROP CONSTRAINT ${ident(fk.name)}`);

    for (const t of tables) {
      doing = `loading table ${ident(t.name)}`;
      await pipeline(
        createReadStream(path.join(dataDir, `${t.name}.copy`)),
        client.query(copyFrom(`COPY ${ident(t.name)} (${t.columns.map(ident).join(', ')}) FROM STDIN`)),
      );
    }

    for (const fk of fks) {
      doing = `re-adding foreign key ${fk.name} on table ${ident(fk.table)}`;
      await client.query(`ALTER TABLE ${ident(fk.table)} ADD CONSTRAINT ${ident(fk.name)} ${fk.def}`);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    // Only a data error (class 22) or a broken constraint (class 23) means the backup's rows are
    // at fault; anything else (a lost connection, a full disk) is not fixed by re-copying it.
    const badData = err instanceof pg.DatabaseError && /^2[23]/.test(err.code ?? '');
    throw new BackupError(
      `Loading the backup data failed while ${doing}: ${describeError(err)}. Nothing was loaded.` +
        (badData
          ? ' The backup does not match its own schema; re-copy the backup file (or re-run the export) and retry.'
          : ''),
    );
  }
}
