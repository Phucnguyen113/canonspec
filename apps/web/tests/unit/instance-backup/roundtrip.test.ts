// End-to-end export → import against real Postgres: the source is the unit-test database, the
// target a second throwaway database on the same server. Needs pg_dump/pg_restore (local or the
// dev docker container); skipped with a warning otherwise.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { packDir, sha256File, unpackArchive } from '../../../src/lib/instance-backup/archive';
import { countRows, listPublicTables, resetPublicSchema, withClient } from '../../../src/lib/instance-backup/db-checks';
import { BackupError } from '../../../src/lib/instance-backup/errors';
import { exportInstance } from '../../../src/lib/instance-backup/export';
import { importInstance, migrateDeploy } from '../../../src/lib/instance-backup/import';
import { utcStamp } from '../../../src/lib/instance-backup/manifest';
import { UNIT_TEST_DATABASE_URL, assertUnitTestDatabase } from '../support/db';
import { createTestDesign, createTestProject, createTestScreen } from '../support/fixtures';
import { testPgTarget } from '../support/pg-target';
import { resetUnitTestDb } from '../support/reset-db';

const target = testPgTarget();

const RESTORE_DB = 'screenspec_restore_unit_test';
const RESTORE_URL = `postgresql://screenspec:screenspec@localhost:5432/${RESTORE_DB}?schema=public`;
const ADMIN_URL = 'postgresql://screenspec:screenspec@localhost:5432/postgres';
const webRoot = path.resolve(__dirname, '..', '..', '..');
const migrationsDir = path.join(webRoot, 'prisma', 'migrations');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);
const TIMEOUT = 120_000;

let tmp: string;
let srcUploads: string;
let dstParent: string;
let dstUploads: string;
let outDir: string;

async function recreateRestoreDb(drop: boolean): Promise<void> {
  assertUnitTestDatabase(RESTORE_URL);
  await withClient(ADMIN_URL, async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${RESTORE_DB} WITH (FORCE)`);
    if (!drop) await c.query(`CREATE DATABASE ${RESTORE_DB}`);
  });
}

async function seed() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const design1 = await createTestDesign(screen.id);
  const design2 = await createTestDesign(screen.id, { label: 'Second' });
  const png = path.join(srcUploads, screen.id, `${design1.id}.png`);
  await fs.mkdir(path.dirname(png), { recursive: true });
  await fs.writeFile(png, PNG);
  return { screen, design1, design2, srcHash: (await sha256File(png)).sha256 };
}

function importInto(
  archive: string,
  extra: { force?: boolean; migrationsDir?: string; webRoot?: string; now?: Date } = {},
) {
  return importInstance({
    archive,
    databaseUrl: RESTORE_URL,
    uploadsRoot: dstUploads,
    migrationsDir: extra.migrationsDir ?? migrationsDir,
    webRoot: extra.webRoot ?? webRoot,
    pg: target!,
    force: extra.force ?? false,
    now: extra.now,
  });
}

// Unpacks an archive, lets `edit` change the staged files, and packs the result next to tmp.
async function repack(archive: string, edit: (dir: string) => Promise<void>): Promise<string> {
  const work = await fs.mkdtemp(path.join(tmp, 'repack-'));
  await unpackArchive(archive, work);
  await edit(work);
  const out = `${work}.tar.gz`;
  await packDir(work, out);
  return out;
}

function exportSource(uploadsRoot = srcUploads, extra: { now?: Date; log?: (m: string) => void } = {}) {
  return exportInstance({ databaseUrl: UNIT_TEST_DATABASE_URL, uploadsRoot, outDir, pg: target!, ...extra });
}

const restoreTables = () => withClient(RESTORE_URL, listPublicTables);

describe.skipIf(!target)('instance export/import round trip', () => {
  beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'roundtrip-test-'));
    srcUploads = path.join(tmp, 'src', 'uploads');
    dstParent = path.join(tmp, 'dst');
    dstUploads = path.join(dstParent, 'uploads');
    outDir = path.join(tmp, 'out dir');
    await recreateRestoreDb(false);
  });

  afterAll(async () => {
    await recreateRestoreDb(true);
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  });

  beforeEach(async () => {
    assertUnitTestDatabase(UNIT_TEST_DATABASE_URL);
    await resetUnitTestDb();
    await withClient(RESTORE_URL, resetPublicSchema);
    for (const d of [srcUploads, dstParent, outDir]) await fs.rm(d, { recursive: true, force: true });
    await fs.mkdir(dstUploads, { recursive: true });
  });

  it('round-trips rows and images into an empty database', async () => {
    const { screen, design1, design2, srcHash } = await seed();
    const lines: string[] = [];
    const exp = await exportSource(srcUploads, { log: (m) => lines.push(m) });
    expect(path.dirname(exp.file)).toBe(outDir);
    expect(path.basename(exp.file)).toMatch(/^screenspec-backup-\d{8}-\d{6}\.tar\.gz$/);
    expect(exp.bytes).toBe((await fs.stat(exp.file)).size);
    expect(exp.imageCount).toBe(1);
    expect(exp.warnings).toEqual([expect.stringContaining(design2.id)]);
    expect(exp.liveExport).toBe(true); // the vitest Prisma pool is connected

    const res = await importInstance({
      archive: exp.file, databaseUrl: RESTORE_URL, uploadsRoot: dstUploads, migrationsDir, webRoot,
      pg: target!, force: false, log: (m) => lines.push(m),
    });
    expect(await withClient(RESTORE_URL, countRows)).toEqual(await withClient(UNIT_TEST_DATABASE_URL, countRows));
    expect((await sha256File(path.join(dstUploads, screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);
    expect(res.missingImages).toEqual([design2.id]);
    expect(lines.filter((l) => /^Export \d\/8:/.test(l))).toHaveLength(8);
    expect(lines.filter((l) => /^Import \d+\/12:/.test(l))).toHaveLength(11); // 6/12 only runs with --force
    expect(lines.join('\n')).not.toMatch(/screenspec:screenspec|postgresql:/);
    expect(res.rowCountWarnings).toEqual([]);
    expect(res.uploadsBackup).toBeNull();
  }, TIMEOUT);

  it('exports an instance with no uploads directory', async () => {
    await createTestProject();
    const exp = await exportSource(path.join(tmp, 'does-not-exist'));
    expect(exp.imageCount).toBe(0);
    expect(exp.warnings).toEqual([]);

    const staged = await fs.mkdtemp(path.join(tmp, 'inspect-'));
    await unpackArchive(exp.file, staged);
    expect(JSON.parse(await fs.readFile(path.join(staged, 'manifest.json'), 'utf8')).uploads).toEqual([]);

    const res = await importInto(exp.file);
    expect(res.missingImages).toEqual([]);
    expect((await withClient(RESTORE_URL, countRows)).Project).toBe(1);
  }, TIMEOUT);

  it('refuses a non-empty target without --force, recovers with it', async () => {
    const { screen, design1, srcHash } = await seed();
    const exp = await exportSource();
    await importInto(exp.file);
    const pngRel = path.join(screen.id, `${design1.id}.png`);
    const before = await withClient(RESTORE_URL, countRows);

    const refused = importInto(exp.file);
    await expect(refused).rejects.toBeInstanceOf(BackupError);
    await expect(refused).rejects.toThrow(/^Import step 5 [\s\S]*Re-run with --force/);
    expect(await withClient(RESTORE_URL, countRows)).toEqual(before);
    expect((await sha256File(path.join(dstUploads, pngRel))).sha256).toBe(srcHash);

    const res = await importInto(exp.file, { force: true });
    expect(res.uploadsBackup).not.toBeNull();
    expect(path.dirname(res.uploadsBackup!)).toBe(dstParent);
    expect(path.basename(res.uploadsBackup!)).toMatch(/^uploads\.bak-\d{8}-\d{6}$/);
    expect((await sha256File(path.join(res.uploadsBackup!, pngRel))).sha256).toBe(srcHash);
    expect((await sha256File(path.join(dstUploads, pngRel))).sha256).toBe(srcHash);
    expect(await withClient(RESTORE_URL, countRows)).toEqual(before);
  }, TIMEOUT);

  it('refuses a non-empty uploads directory without --force', async () => {
    await seed();
    const exp = await exportSource();
    await fs.writeFile(path.join(dstUploads, 'stray.png'), PNG);

    await expect(importInto(exp.file)).rejects.toThrow(/^Import step 5 [\s\S]*is not empty[\s\S]*--force/);
    expect(await restoreTables()).toEqual([]);
    expect(await fs.readdir(dstUploads)).toEqual(['stray.png']);
  }, TIMEOUT);

  it('a failure after the restore says to re-run with --force, which recovers', async () => {
    const { screen, design1, srcHash } = await seed();
    const exp = await exportSource();
    const noPrisma = await fs.mkdtemp(path.join(tmp, 'no-prisma-'));

    const failed = importInto(exp.file, { webRoot: noPrisma });
    await expect(failed).rejects.toBeInstanceOf(BackupError);
    await expect(failed).rejects.toThrow(/step 10[\s\S]*partially imported[\s\S]*--force/);
    expect(await restoreTables()).not.toEqual([]);

    const res = await importInto(exp.file, { force: true });
    expect(path.basename(res.uploadsBackup!)).toMatch(/^uploads\.bak-/);
    expect((await sha256File(path.join(dstUploads, screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);
    expect(await withClient(RESTORE_URL, countRows)).toEqual(await withClient(UNIT_TEST_DATABASE_URL, countRows));
  }, TIMEOUT);

  it('--force refuses before touching anything when the .bak name is taken', async () => {
    const { screen, design1, srcHash } = await seed();
    const exp = await exportSource();
    await importInto(exp.file);
    const before = await withClient(RESTORE_URL, countRows);
    const now = new Date('2026-10-08T01:02:03Z');
    await fs.mkdir(`${dstUploads}.bak-${utcStamp(now)}`);

    await expect(importInto(exp.file, { force: true, now })).rejects.toThrow(
      /^Import step 6 \(move uploads aside\) failed: [\s\S]*already exists/,
    );
    expect(await withClient(RESTORE_URL, countRows)).toEqual(before);
    expect((await sha256File(path.join(dstUploads, screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);
  }, TIMEOUT);

  it('fails on a row-count mismatch when the backup was taken with the app stopped', async () => {
    await seed();
    const exp = await exportSource();
    const offline = await repack(exp.file, async (dir) => {
      const file = path.join(dir, 'manifest.json');
      const m = JSON.parse(await fs.readFile(file, 'utf8'));
      m.liveExport = false;
      m.rowCounts.Project += 1;
      await fs.writeFile(file, JSON.stringify(m));
    });

    await expect(importInto(offline)).rejects.toThrow(/^Import step 8 [\s\S]*Project: expected 2, got 1[\s\S]*--force/);
  }, TIMEOUT);

  it('fails when a table is missing, even for a live export', async () => {
    await seed();
    const exp = await exportSource();
    const ghost = await repack(exp.file, async (dir) => {
      const file = path.join(dir, 'manifest.json');
      const m = JSON.parse(await fs.readFile(file, 'utf8'));
      expect(m.liveExport).toBe(true);
      m.rowCounts.GhostTable = 3;
      await fs.writeFile(file, JSON.stringify(m));
    });

    await expect(importInto(ghost)).rejects.toThrow(
      /^Import step 8 [\s\S]*GhostTable: expected 3, got table missing[\s\S]*--force/,
    );
  }, TIMEOUT);

  it('--force refuses an unreadable dump before wiping the target', async () => {
    await seed();
    const exp = await exportSource();
    await importInto(exp.file);
    const before = await withClient(RESTORE_URL, countRows);
    // A dump pg_restore cannot read (e.g. made by a newer pg_dump) but with a matching checksum.
    const unreadable = await repack(exp.file, async (dir) => {
      const dump = path.join(dir, 'db.dump');
      await fs.writeFile(dump, 'PGDMP but not really a custom-format dump');
      const file = path.join(dir, 'manifest.json');
      const m = JSON.parse(await fs.readFile(file, 'utf8'));
      m.dbDump = await sha256File(dump);
      await fs.writeFile(file, JSON.stringify(m));
    });

    await expect(importInto(unreadable, { force: true })).rejects.toThrow(/^Import step 3 [\s\S]*pg_restore/);
    expect(await withClient(RESTORE_URL, countRows)).toEqual(before);
    expect(await fs.readdir(dstParent)).toEqual(['uploads']); // nothing moved aside
  }, TIMEOUT);

  it('writes the archive readable only by its owner', async () => {
    await createTestProject();
    const exp = await exportSource();
    if (process.platform !== 'win32') expect((await fs.stat(exp.file)).mode & 0o777).toBe(0o600);
  }, TIMEOUT);

  it('runs prisma migrate deploy without pnpm on PATH', async () => {
    const saved = process.env.PATH;
    process.env.PATH = '';
    try {
      await migrateDeploy(webRoot, RESTORE_URL);
    } finally {
      process.env.PATH = saved;
    }
    expect(await restoreTables()).toContain('_prisma_migrations');
  }, TIMEOUT);

  it('runs prisma migrate deploy against the target database, not the process DATABASE_URL', async () => {
    await seed();
    const exp = await exportSource();
    const saved = process.env.DATABASE_URL;
    // If the import let migrate deploy inherit this, step 10 would fail to connect.
    process.env.DATABASE_URL = 'postgresql://nobody:nothing@127.0.0.1:1/unreachable_unit_test';
    try {
      await expect(importInto(exp.file)).resolves.toMatchObject({ rowCountWarnings: [] });
    } finally {
      process.env.DATABASE_URL = saved;
    }
  }, TIMEOUT);

  it('never overwrites an existing archive', async () => {
    await createTestProject();
    const now = new Date('2026-10-08T01:02:03Z');
    const first = await exportSource(srcUploads, { now });
    const size = (await fs.stat(first.file)).size;
    await expect(exportSource(srcUploads, { now })).rejects.toThrow(/already exists/);
    expect((await fs.stat(first.file)).size).toBe(size);
    expect(await fs.readdir(outDir)).toEqual([path.basename(first.file)]);
  }, TIMEOUT);

  it('refuses a tampered archive', async () => {
    await seed();
    const exp = await exportSource();
    const tampered = await repack(exp.file, async (dir) => {
      const dump = path.join(dir, 'db.dump');
      const bytes = await fs.readFile(dump);
      bytes[bytes.length - 1] ^= 0xff;
      await fs.writeFile(dump, bytes);
    });

    const leftovers = async () => (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('screenspec-import-'));
    const tempBefore = await leftovers();
    const attempt = importInto(tampered);
    await expect(attempt).rejects.toBeInstanceOf(BackupError);
    await expect(attempt).rejects.toThrow(/checksum/);
    expect(await restoreTables()).toEqual([]);
    expect(await leftovers()).toEqual(tempBefore);
  }, TIMEOUT);

  it('refuses a backup from newer code', async () => {
    await seed();
    const exp = await exportSource();
    const oldCode = await fs.mkdtemp(path.join(tmp, 'migrations-'));
    await fs.mkdir(path.join(oldCode, '20260711075615_init'));

    await expect(importInto(exp.file, { migrationsDir: oldCode })).rejects.toThrow(/git pull/);
    expect(await restoreTables()).toEqual([]);
  }, TIMEOUT);

  it('refuses while another client is connected to the target', async () => {
    await seed();
    const exp = await exportSource();
    const other = new pg.Client({ connectionString: RESTORE_URL.replace(/\?.*$/, '') });
    await other.connect();
    try {
      await expect(importInto(exp.file)).rejects.toThrow(/systemctl stop/);
    } finally {
      await other.end();
    }
    expect(await restoreTables()).toEqual([]);
  }, TIMEOUT);
});
