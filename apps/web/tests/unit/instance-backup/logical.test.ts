// Logical dump/load (backup format 2) against a throwaway database: seed through SQL, dump,
// rebuild the schema from migrations, load, and compare every row as JSON text.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  appliedMigrations,
  listPublicTables,
  resetPublicSchema,
  withClient,
  type Client,
} from '../../../src/lib/instance-backup/db-checks';
import { BackupError } from '../../../src/lib/instance-backup/errors';
import { dumpTables, loadTables } from '../../../src/lib/instance-backup/logical';
import type { TableEntry } from '../../../src/lib/instance-backup/manifest';
import { applyMigrations } from '../../../src/lib/instance-backup/migrations';
import { SCRATCH_URL, recreateScratchDb, resetScratchSchema } from '../support/scratch-db';

const migrationsDir = path.resolve(__dirname, '..', '..', '..', 'prisma', 'migrations');
const TIMEOUT = 60_000;
let allMigrations: string[];
let tmp: string;

const q = (id: string) => `"${id.replaceAll('"', '""')}"`;
const db = <T>(fn: (c: Client) => Promise<T>) => withClient(SCRATCH_URL, fn);

async function rebuildSchema(c: Client): Promise<void> {
  await resetPublicSchema(c);
  await applyMigrations(c, migrationsDir, allMigrations);
}

/** Every row of every data table as JSON text, sorted, keyed by table. */
async function snapshot(c: Client): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const t of await listPublicTables(c)) {
    if (t === '_prisma_migrations') continue;
    const { rows } = await c.query<{ r: string }>(`SELECT row_to_json(t)::text AS r FROM ${q(t)} t ORDER BY 1`);
    out[t] = rows.map((r) => r.r);
  }
  return out;
}

async function fkCount(c: Client): Promise<number> {
  const { rows } = await c.query<{ n: string }>(
    `SELECT count(*) AS n FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace`,
  );
  return Number(rows[0].n);
}

const lineCount = async (file: string) => (await fs.readFile(file, 'utf8')).split('\n').length - 1;

async function seedProjectScreen(c: Client): Promise<void> {
  await c.query(`INSERT INTO "Project" (id, name) VALUES ('p1', 'Project 1')`);
  await c.query(`INSERT INTO "Screen" (id, "projectId", "screenId", name) VALUES ('s1', 'p1', 'SCR-1', 'Screen 1')`);
}

// A table the migrations do not have, to cover types and identifiers the schema lacks.
const ODD_TABLE = `CREATE TABLE "Odd ""Table""" (
  id integer PRIMARY KEY, "we""ird" text, ts timestamptz(6), b bytea, n numeric, tags text[]
)`;

beforeAll(async () => {
  allMigrations = (await fs.readdir(migrationsDir, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  await recreateScratchDb();
});
afterAll(() => recreateScratchDb(true));

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'logical-test-'));
  await resetScratchSchema();
  await db((c) => applyMigrations(c, migrationsDir, allMigrations));
}, TIMEOUT);
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe('dumpTables / loadTables', () => {
  it('round-trips every column type', async () => {
    const dataDir = path.join(tmp, 'data');
    const before = await db(async (c) => {
      const tricky = 'tab\there\nnewline \\ backslash \\N carriage\r end';
      await c.query(
        `INSERT INTO "Project" (id, name, "isoCerts", "createdAt", languages) VALUES
           ('p1', $1, NULL, '2026-11-15 01:02:03.456', $2),
           ('p2', '\\N', '', '1999-12-31 23:59:59.999', NULL)`,
        [tricky, ['vi', 'a,b', 'c"d', '{x}', null, '\\N']],
      );
      await c.query(
        `INSERT INTO "Screen" (id, "projectId", "screenId", name, description, "issueDate")
         VALUES ('s1', 'p1', 'SCR-1', 'Screen 1', $1, '2026-01-01 00:00:00.123')`,
        [tricky],
      );
      await c.query(`INSERT INTO "Section" (id, "screenId", code, name, "order") VALUES ('sec1', 's1', 'A', $1::jsonb, 1)`, [
        JSON.stringify({ vi: tricky, en: null, nested: { n: 1.5, list: [true, '\\N'] } }),
      ]);
      await c.query(ODD_TABLE);
      await c.query(
        `INSERT INTO "Odd ""Table""" VALUES
           (1, $1, '2026-11-15 01:02:03.123456+07', '\\x00ff0a5c', 12345678901234567890.123456789, $2),
           (2, NULL, NULL, NULL, NULL, NULL)`,
        [tricky, ['x', null]],
      );
      return snapshot(c);
    });
    expect(before.Project).toHaveLength(2);
    expect(before['Odd "Table"']).toHaveLength(2);

    const dump = await db((c) => dumpTables(c, dataDir));
    const after = await db(async (c) => {
      await rebuildSchema(c);
      await c.query(ODD_TABLE);
      await loadTables(c, dataDir, dump.tables);
      return snapshot(c);
    });
    expect(after).toEqual(before);
    const odd = dump.tables.find((t) => t.name === 'Odd "Table"');
    expect(odd).toMatchObject({ columns: ['id', 'we"ird', 'ts', 'b', 'n', 'tags'], rows: 2, file: 'data/Odd "Table".copy' });
  }, TIMEOUT);

  it('counts rows in the dump snapshot', async () => {
    const dataDir = path.join(tmp, 'data');
    await db(seedProjectScreen);
    // Insert a Project from a second connection after every statement the dump runs inside its
    // transaction (the first one takes the snapshot): none of those rows may reach a data file
    // or a row count.
    let inserted = 0;
    const dump = await db((other) =>
      db((c) => {
        let begun = false;
        const spy = new Proxy(c, {
          get(target, prop) {
            if (prop !== 'query') {
              const v = Reflect.get(target, prop) as unknown;
              return typeof v === 'function' ? v.bind(target) : v;
            }
            return (...args: unknown[]) => {
              const run = () => (target.query as (...a: unknown[]) => unknown)(...args);
              if (typeof args[0] !== 'string') return run();
              if (!begun) {
                begun = /^BEGIN/.test(args[0]);
                return run();
              }
              return (run() as Promise<unknown>).then(async (result) => {
                inserted += 1;
                await other.query(`INSERT INTO "Project" (id, name) VALUES ($1, 'late')`, [`late-${inserted}`]);
                return result;
              });
            };
          },
        });
        return dumpTables(spy, dataDir);
      }),
    );
    expect(inserted).toBeGreaterThan(1);
    for (const t of dump.tables) {
      expect(await lineCount(path.join(dataDir, `${t.name}.copy`)), t.name).toBe(t.rows);
    }
    expect(dump.tables.find((t) => t.name === 'Project')?.rows).toBe(1);
    expect(dump.tables.find((t) => t.name === 'Screen')?.rows).toBe(1);
  }, TIMEOUT);

  it('loads tables whose foreign keys point at later tables', async () => {
    const dataDir = path.join(tmp, 'data');
    const before = await db(async (c) => {
      await seedProjectScreen(c);
      // "Design" sorts before "Screen", which it references.
      await c.query(
        `INSERT INTO "Design" (id, "screenId", label, "order", "backgroundImage", width, height)
         VALUES ('d1', 's1', 'Main', 0, 'd1.png', 100, 200)`,
      );
      return snapshot(c);
    });
    const dump = await db((c) => dumpTables(c, dataDir));
    expect(dump.tables.map((t) => t.name).indexOf('Design')).toBeLessThan(dump.tables.map((t) => t.name).indexOf('Screen'));
    const after = await db(async (c) => {
      await rebuildSchema(c);
      await loadTables(c, dataDir, dump.tables);
      return snapshot(c);
    });
    expect(after).toEqual(before);
  }, TIMEOUT);

  it('loads a self-referencing row', async () => {
    const dataDir = path.join(tmp, 'data');
    const before = await db(async (c) => {
      await seedProjectScreen(c);
      const node = (id: string) =>
        c.query(
          `INSERT INTO "Node" (id, "screenId", "zOrder", "badgeNumber", "itemName", "itemType")
           VALUES ($1, 's1', 0, 1, '{}', 'text')`,
          [id],
        );
      await node('n2');
      await node('n1');
      await c.query(`UPDATE "Node" SET "nestedInId" = 'n1' WHERE id = 'n1'`); // points at itself
      await c.query(`UPDATE "Node" SET "collapsedIntoId" = 'n1' WHERE id = 'n2'`); // at a row after it
      return snapshot(c);
    });
    const dump = await db((c) => dumpTables(c, dataDir));
    const after = await db(async (c) => {
      await rebuildSchema(c);
      await loadTables(c, dataDir, dump.tables);
      return snapshot(c);
    });
    expect(after).toEqual(before);
    expect(after.Node).toHaveLength(2);
  }, TIMEOUT);

  it('loads by column name', async () => {
    const dataDir = path.join(tmp, 'data');
    const before = await db(async (c) => {
      await c.query(
        `INSERT INTO "Project" (id, name, "isoCerts", languages) VALUES ('p1', 'Project 1', 'ISO 9001', '{vi}')`,
      );
      return snapshot(c);
    });
    const dump = await db((c) => dumpTables(c, dataDir));
    const after = await db(async (c) => {
      await rebuildSchema(c);
      const project = dump.tables.find((t) => t.name === 'Project')!;
      const reversed = [...project.columns].reverse().map(q).join(', ');
      await c.query(`ALTER TABLE "Project" RENAME TO "Project_old"`);
      await c.query(`CREATE TABLE "Project" AS SELECT ${reversed} FROM "Project_old" WITH NO DATA`);
      await c.query(`DROP TABLE "Project_old" CASCADE`);
      await loadTables(c, dataDir, dump.tables);
      return snapshot(c);
    });
    expect(after.Project.map((r) => JSON.parse(r))).toEqual(before.Project.map((r) => JSON.parse(r)));
  }, TIMEOUT);

  describe('on a bad row', () => {
    async function dumpAndBreak(edit: (dataDir: string, tables: TableEntry[]) => Promise<void>) {
      const dataDir = path.join(tmp, 'data');
      await db(seedProjectScreen);
      const dump = await db((c) => dumpTables(c, dataDir));
      await edit(dataDir, dump.tables);
      return db(async (c) => {
        await rebuildSchema(c);
        const fks = await fkCount(c);
        const err = await loadTables(c, dataDir, dump.tables).then(
          () => null,
          (e: unknown) => e,
        );
        return { err, fks, fksAfter: await fkCount(c), rows: await snapshot(c) };
      });
    }

    function expectRolledBack(r: Awaited<ReturnType<typeof dumpAndBreak>>) {
      expect(r.fksAfter).toBe(r.fks);
      expect(r.fks).toBeGreaterThan(0);
      for (const [table, rows] of Object.entries(r.rows)) expect(rows, table).toEqual([]);
    }

    it('rolls back everything on a row whose parent is missing', async () => {
      const r = await dumpAndBreak((dir) => fs.writeFile(path.join(dir, 'Project.copy'), ''));
      expect(r.err).toBeInstanceOf(BackupError);
      expect((r.err as Error).message).toMatch(/"Screen"/);
      expect((r.err as Error).message).toMatch(/Screen_projectId_fkey/);
      expectRolledBack(r);
    }, TIMEOUT);

    it('rolls back everything on a value that does not parse, without echoing it', async () => {
      const r = await dumpAndBreak(async (dir, tables) => {
        const file = path.join(dir, 'Screen.copy');
        const [line] = (await fs.readFile(file, 'utf8')).split('\n');
        const columns = tables.find((t) => t.name === 'Screen')!.columns;
        const values = line.split('\t');
        values[columns.indexOf('id')] = 's2';
        values[columns.indexOf('issueDate')] = 'SECRET-VALUE';
        await fs.writeFile(file, `${line}\n${values.join('\t')}\n`);
      });
      expect(r.err).toBeInstanceOf(BackupError);
      const msg = (r.err as Error).message;
      expect(msg).toMatch(/"Screen"/);
      expect(msg).toMatch(/line 2/);
      expect(msg).not.toMatch(/SECRET-VALUE|SCR-1|Screen 1/);
      expectRolledBack(r);
    }, TIMEOUT);
  });

  it('skips _prisma_migrations', async () => {
    const dataDir = path.join(tmp, 'data');
    const dump = await db(async (c) => {
      await c.query(
        `INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at, rolled_back_at, applied_steps_count)
         VALUES ('rb', 'x', '20990101000000_rolled_back', now(), now(), 0),
                ('nf', 'x', '20990101000001_unfinished', NULL, NULL, 0)`,
      );
      const d = await dumpTables(c, dataDir);
      expect(d.migrations).toEqual(await appliedMigrations(c));
      return d;
    });
    expect(dump.migrations).toEqual(allMigrations);
    expect(dump.tables.map((t) => t.name)).not.toContain('_prisma_migrations');
    expect(dump.tables.map((t) => t.name)).toEqual([...dump.tables.map((t) => t.name)].sort());
    await expect(fs.access(path.join(dataDir, '_prisma_migrations.copy'))).rejects.toThrow();
  }, TIMEOUT);
});
