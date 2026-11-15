// End-to-end export → import against real Postgres: the source is the unit-test database, the
// target a second throwaway database on the same server. Export writes format 2 (no Postgres
// tools needed). Format 1 archives are built here the way the old export did (pg_dump), so the
// format 1 import path stays covered; those tests need pg_dump/pg_restore (local or the dev
// docker container) and are skipped with a warning otherwise.
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { packDir, sha256File, unpackArchive } from '../../../src/lib/instance-backup/archive';
import {
  appliedMigrations,
  countRows,
  listDesigns,
  listPublicTables,
  otherConnectionCount,
  resetPublicSchema,
  serverVersion,
  snapshotStats,
  withClient,
} from '../../../src/lib/instance-backup/db-checks';
import { BackupError } from '../../../src/lib/instance-backup/errors';
import { exportInstance } from '../../../src/lib/instance-backup/export';
import { copyAndHash, listImageFiles, missingDesignImages } from '../../../src/lib/instance-backup/images';
import { importInstance, migrateDeploy, type ImportOptions } from '../../../src/lib/instance-backup/import';
import { utcStamp, type ManifestV1, type ManifestV2 } from '../../../src/lib/instance-backup/manifest';
import { applyMigrations } from '../../../src/lib/instance-backup/migrations';
import { parseDatabaseUrl, runPgDump } from '../../../src/lib/instance-backup/pg-tools';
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
const FORMAT1_REFUSAL =
  'This backup is format 1 (made with pg_dump by an older Screen-spec). Update the old server\'s code, run "pnpm instance:export" there again, and restore the new file.';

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

function importInto(archive: string, extra: Partial<ImportOptions> = {}) {
  return importInstance({
    archive,
    databaseUrl: RESTORE_URL,
    uploadsRoot: dstUploads,
    migrationsDir,
    webRoot,
    pg: target ?? undefined,
    force: false,
    ...extra,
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

// Either format's fields, so a test can edit whichever its archive has.
type EditableManifest = Omit<ManifestV1, 'formatVersion'> & Omit<ManifestV2, 'formatVersion'>;

async function editManifest(dir: string, edit: (m: EditableManifest) => void | Promise<void>): Promise<void> {
  const file = path.join(dir, 'manifest.json');
  const m = JSON.parse(await fs.readFile(file, 'utf8')) as EditableManifest;
  await edit(m);
  await fs.writeFile(file, JSON.stringify(m));
}

function exportSource(uploadsRoot = srcUploads, extra: { now?: Date; log?: (m: string) => void } = {}) {
  return exportInstance({ databaseUrl: UNIT_TEST_DATABASE_URL, uploadsRoot, outDir, ...extra });
}

/** A format 1 archive (pg_dump + manifest v1), built the way the export did before format 2. */
async function exportFormat1(uploadsRoot = srcUploads): Promise<string> {
  const url = UNIT_TEST_DATABASE_URL;
  const staging = await fs.mkdtemp(path.join(tmp, 'format1-'));
  const { server, liveExport } = await withClient(url, async (c) => ({
    server: await serverVersion(c),
    liveExport: (await otherConnectionCount(c)) > 0,
  }));
  const dumpFile = path.join(staging, 'db.dump');
  await runPgDump(target!, parseDatabaseUrl(url), dumpFile);
  const dbDump = await sha256File(dumpFile);
  const { migrations, rowCounts } = await withClient(url, snapshotStats);
  const files = await listImageFiles(uploadsRoot);
  await fs.mkdir(path.join(staging, 'uploads'));
  const uploads = await copyAndHash(uploadsRoot, path.join(staging, 'uploads'), files);
  const warnings = missingDesignImages(await withClient(url, listDesigns), new Set(files)).map(
    (id) => `Design ${id} has no image file`,
  );
  const manifest: ManifestV1 = {
    formatVersion: 1,
    createdAt: new Date().toISOString(),
    postgresServerVersion: server.full,
    liveExport,
    migrations,
    rowCounts,
    dbDump,
    uploads,
    warnings,
  };
  await fs.writeFile(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const file = `${staging}.tar.gz`;
  await packDir(staging, file);
  return file;
}

const restoreTables = () => withClient(RESTORE_URL, listPublicTables);

/** Every row of a table as JSON text, sorted, to compare source and target exactly. */
async function tableRows(url: string, table: string): Promise<string[]> {
  return withClient(url, async (c) => {
    const { rows } = await c.query<{ j: string }>(`SELECT row_to_json(t)::text AS j FROM "${table}" t`);
    return rows.map((r) => r.j).sort();
  });
}

const leftoverImportDirs = async () => (await fs.readdir(os.tmpdir())).filter((n) => n.startsWith('screenspec-import-'));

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

// Import behaviour shared by both formats: the same checks, numbered per format.
const FORMATS = [
  { format: 2, skip: false, make: async () => (await exportSource()).file, forceStep: 5, tamper: 'data/Project.copy' },
  { format: 1, skip: !target, make: () => exportFormat1(), forceStep: 6, tamper: 'db.dump' },
] as const;

for (const f of FORMATS) {
  describe.skipIf(f.skip)(`format ${f.format} import`, () => {
    it('round-trips rows and images into an empty database', async () => {
      const { screen, design1, design2, srcHash } = await seed();
      const archive = await f.make();
      const lines: string[] = [];
      const res = await importInto(archive, { log: (m) => lines.push(m) });
      expect(await withClient(RESTORE_URL, countRows)).toEqual(await withClient(UNIT_TEST_DATABASE_URL, countRows));
      expect((await sha256File(path.join(dstUploads, screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);
      expect(res.missingImages).toEqual([design2.id]);
      expect(lines.filter((l) => /^Import \d+\/12:/.test(l))).toHaveLength(11); // the --force step only runs with --force
      expect(lines.join('\n')).not.toMatch(/screenspec:screenspec|postgresql:/);
      expect(res.rowCountWarnings).toEqual([]);
      expect(res.uploadsBackup).toBeNull();
    }, TIMEOUT);

    it('refuses a non-empty target without --force, recovers with it', async () => {
      const { screen, design1, srcHash } = await seed();
      const archive = await f.make();
      await importInto(archive);
      const pngRel = path.join(screen.id, `${design1.id}.png`);
      const before = await withClient(RESTORE_URL, countRows);

      const refused = importInto(archive);
      await expect(refused).rejects.toBeInstanceOf(BackupError);
      await expect(refused).rejects.toThrow(new RegExp(`^Import step ${f.forceStep - 1} [\\s\\S]*Re-run with --force`));
      expect(await withClient(RESTORE_URL, countRows)).toEqual(before);
      expect((await sha256File(path.join(dstUploads, pngRel))).sha256).toBe(srcHash);

      const res = await importInto(archive, { force: true });
      expect(res.uploadsBackup).not.toBeNull();
      expect(path.dirname(res.uploadsBackup!)).toBe(dstParent);
      expect(path.basename(res.uploadsBackup!)).toMatch(/^uploads\.bak-\d{8}-\d{6}$/);
      expect((await sha256File(path.join(res.uploadsBackup!, pngRel))).sha256).toBe(srcHash);
      expect((await sha256File(path.join(dstUploads, pngRel))).sha256).toBe(srcHash);
      expect(await withClient(RESTORE_URL, countRows)).toEqual(before);
    }, TIMEOUT);

    it('refuses a non-empty uploads directory without --force', async () => {
      await seed();
      const archive = await f.make();
      await fs.writeFile(path.join(dstUploads, 'stray.png'), PNG);

      await expect(importInto(archive)).rejects.toThrow(
        new RegExp(`^Import step ${f.forceStep - 1} [\\s\\S]*is not empty[\\s\\S]*--force`),
      );
      expect(await restoreTables()).toEqual([]);
      expect(await fs.readdir(dstUploads)).toEqual(['stray.png']);
    }, TIMEOUT);

    it('a failure after the restore says to re-run with --force, which recovers', async () => {
      const { screen, design1, srcHash } = await seed();
      const archive = await f.make();
      const noPrisma = await fs.mkdtemp(path.join(tmp, 'no-prisma-'));

      const failed = importInto(archive, { webRoot: noPrisma });
      await expect(failed).rejects.toBeInstanceOf(BackupError);
      await expect(failed).rejects.toThrow(/step 10[\s\S]*partially imported[\s\S]*--force/);
      expect(await restoreTables()).not.toEqual([]);

      const res = await importInto(archive, { force: true });
      expect(path.basename(res.uploadsBackup!)).toMatch(/^uploads\.bak-/);
      expect((await sha256File(path.join(dstUploads, screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);
      expect(await withClient(RESTORE_URL, countRows)).toEqual(await withClient(UNIT_TEST_DATABASE_URL, countRows));
    }, TIMEOUT);

    it('--force refuses before touching anything when the .bak name is taken', async () => {
      const { screen, design1, srcHash } = await seed();
      const archive = await f.make();
      await importInto(archive);
      const before = await withClient(RESTORE_URL, countRows);
      const now = new Date('2026-10-08T01:02:03Z');
      await fs.mkdir(`${dstUploads}.bak-${utcStamp(now)}`);

      await expect(importInto(archive, { force: true, now })).rejects.toThrow(
        new RegExp(`^Import step ${f.forceStep} \\(move uploads aside\\) failed: [\\s\\S]*already exists`),
      );
      expect(await withClient(RESTORE_URL, countRows)).toEqual(before);
      expect((await sha256File(path.join(dstUploads, screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);
    }, TIMEOUT);

    it('runs prisma migrate deploy against the target database, not the process DATABASE_URL', async () => {
      await seed();
      const archive = await f.make();
      const saved = process.env.DATABASE_URL;
      // If the import let migrate deploy inherit this, step 10 would fail to connect.
      process.env.DATABASE_URL = 'postgresql://nobody:nothing@127.0.0.1:1/unreachable_unit_test';
      try {
        await expect(importInto(archive)).resolves.toMatchObject({ rowCountWarnings: [] });
      } finally {
        process.env.DATABASE_URL = saved;
      }
    }, TIMEOUT);

    it('refuses a tampered archive', async () => {
      await seed();
      const archive = await f.make();
      const tampered = await repack(archive, async (dir) => {
        const file = path.join(dir, f.tamper);
        const bytes = await fs.readFile(file);
        bytes[bytes.length - 1] ^= 0xff;
        await fs.writeFile(file, bytes);
      });

      const tempBefore = await leftoverImportDirs();
      const attempt = importInto(tampered);
      await expect(attempt).rejects.toBeInstanceOf(BackupError);
      await expect(attempt).rejects.toThrow(/^Import step 1 [\s\S]*checksum/);
      expect(await restoreTables()).toEqual([]);
      expect(await fs.readdir(dstUploads)).toEqual([]);
      expect(await leftoverImportDirs()).toEqual(tempBefore);
    }, TIMEOUT);

    it('refuses a backup from newer code', async () => {
      await seed();
      const archive = await f.make();
      const oldCode = await fs.mkdtemp(path.join(tmp, 'migrations-'));
      await fs.mkdir(path.join(oldCode, '20260711075615_init'));

      await expect(importInto(archive, { migrationsDir: oldCode })).rejects.toThrow(/git pull/);
      expect(await restoreTables()).toEqual([]);
    }, TIMEOUT);

    it('refuses while another client is connected to the target', async () => {
      await seed();
      const archive = await f.make();
      const other = new pg.Client({ connectionString: RESTORE_URL.replace(/\?.*$/, '') });
      await other.connect();
      try {
        await expect(importInto(archive)).rejects.toThrow(/systemctl stop/);
      } finally {
        await other.end();
      }
      expect(await restoreTables()).toEqual([]);
    }, TIMEOUT);
  });
}

describe('format 2 export and import', () => {
  it('format 2 round trip', async () => {
    const { screen, design1, design2, srcHash } = await seed();
    const lines: string[] = [];
    const exp = await exportSource(srcUploads, { log: (m) => lines.push(m) });
    expect(path.dirname(exp.file)).toBe(outDir);
    expect(path.basename(exp.file)).toMatch(/^screenspec-backup-\d{8}-\d{6}\.tar\.gz$/);
    expect(exp.bytes).toBe((await fs.stat(exp.file)).size);
    expect(exp.imageCount).toBe(1);
    expect(exp.warnings).toEqual([expect.stringContaining(design2.id)]);
    expect(exp).not.toHaveProperty('liveExport');
    expect(lines.filter((l) => /^Export \d\/7:/.test(l))).toHaveLength(7);

    const staged = await fs.mkdtemp(path.join(tmp, 'inspect-'));
    await unpackArchive(exp.file, staged);
    const manifest = JSON.parse(await fs.readFile(path.join(staged, 'manifest.json'), 'utf8'));
    expect(manifest.formatVersion).toBe(2);
    expect(manifest).not.toHaveProperty('liveExport');
    const names: string[] = manifest.tables.map((t: { name: string }) => t.name);
    expect(names).toEqual(expect.arrayContaining(['Design', 'Project', 'Screen']));
    expect(names).not.toContain('_prisma_migrations');
    expect((await fs.readdir(path.join(staged, 'data'))).sort()).toEqual(names.map((n) => `${n}.copy`).sort());
    expect(await fs.readdir(staged)).not.toContain('db.dump');
    expect(manifest.uploads.map((u: { path: string }) => u.path)).toEqual([`${screen.id}/${design1.id}.png`]);
    expect((await sha256File(path.join(staged, 'uploads', screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);

    const res = await importInto(exp.file, { pg: undefined, log: (m) => lines.push(m) });
    expect(await withClient(RESTORE_URL, countRows)).toEqual(await withClient(UNIT_TEST_DATABASE_URL, countRows));
    for (const t of ['Project', 'Screen', 'Design']) {
      expect(await tableRows(RESTORE_URL, t)).toEqual(await tableRows(UNIT_TEST_DATABASE_URL, t));
    }
    expect((await sha256File(path.join(dstUploads, screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);
    expect(res.missingImages).toEqual([design2.id]);
    expect(lines.filter((l) => /^Import \d+\/12:/.test(l))).toHaveLength(11);
    expect(lines.join('\n')).not.toMatch(/screenspec:screenspec|postgresql:/);
    expect(await withClient(RESTORE_URL, appliedMigrations)).toEqual(manifest.migrations);
  }, TIMEOUT);

  it('format 2 import onto newer code', async () => {
    await seed();
    const exp = await exportSource();
    const newer = await fs.mkdtemp(path.join(tmp, 'newer-'));
    await fs.cp(migrationsDir, newer, { recursive: true });
    await fs.mkdir(path.join(newer, '29990101000000_extra'));
    await fs.writeFile(
      path.join(newer, '29990101000000_extra', 'migration.sql'),
      'ALTER TABLE "Project" ADD COLUMN "extraTest" text;\n',
    );
    const finishMigrations = () =>
      withClient(RESTORE_URL, async (c) => {
        const applied = new Set(await appliedMigrations(c));
        const all = (await fs.readdir(newer, { withFileTypes: true }))
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
          .sort();
        await applyMigrations(c, newer, all.filter((n) => !applied.has(n)));
      });

    await importInto(exp.file, { migrationsDir: newer, webRoot: undefined, pg: undefined, finishMigrations });
    const cols = await withClient(RESTORE_URL, async (c) => {
      const { rows } = await c.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'Project' AND column_name = 'extraTest'`,
      );
      return rows;
    });
    expect(cols).toHaveLength(1);
    expect((await withClient(RESTORE_URL, appliedMigrations)).at(-1)).toBe('29990101000000_extra');
    expect(await withClient(RESTORE_URL, countRows)).toEqual(await withClient(UNIT_TEST_DATABASE_URL, countRows));
    expect(await tableRows(RESTORE_URL, 'Screen')).toEqual(await tableRows(UNIT_TEST_DATABASE_URL, 'Screen'));
  }, TIMEOUT);

  it('format 2 missing data file is refused at the checksum step, with --force on a populated target', async () => {
    const { screen, design1, srcHash } = await seed();
    const exp = await exportSource();
    await importInto(exp.file);
    const before = await withClient(RESTORE_URL, countRows);
    const incomplete = await repack(exp.file, (dir) => fs.rm(path.join(dir, 'data', 'Screen.copy')));

    await expect(importInto(incomplete, { force: true })).rejects.toThrow(/^Import step 1 [\s\S]*data\/Screen\.copy/);
    expect(await withClient(RESTORE_URL, countRows)).toEqual(before);
    expect(await fs.readdir(dstParent)).toEqual(['uploads']); // nothing moved aside
    expect((await sha256File(path.join(dstUploads, screen.id, `${design1.id}.png`))).sha256).toBe(srcHash);
  }, TIMEOUT);

  it('format 2 row count mismatch', async () => {
    await seed();
    const exp = await exportSource();
    const wrong = await repack(exp.file, (dir) =>
      editManifest(dir, (m) => {
        m.tables.find((t) => t.name === 'Project')!.rows += 1;
      }),
    );

    await expect(importInto(wrong)).rejects.toThrow(
      /^Import step 8 [\s\S]*Project: expected 2, got 1[\s\S]*restore is incomplete[\s\S]*--force/,
    );
  }, TIMEOUT);

  it('a failed load says the target has the schema but no data, and --force recovers', async () => {
    await seed();
    const exp = await exportSource();
    // Project rows gone but the checksum matches: Screen's foreign key cannot be re-added.
    const orphaned = await repack(exp.file, async (dir) => {
      const file = path.join(dir, 'data', 'Project.copy');
      await fs.writeFile(file, '');
      const sum = await sha256File(file);
      await editManifest(dir, (m) => {
        Object.assign(m.tables.find((t) => t.name === 'Project')!, { rows: 0, ...sum });
      });
    });

    const failed = importInto(orphaned);
    await expect(failed).rejects.toBeInstanceOf(BackupError);
    await expect(failed).rejects.toThrow(
      /^Import step 7 [\s\S]*Screen_projectId_fkey[\s\S]*has the backup's schema but no data[\s\S]*re-run the import with --force/,
    );
    expect(await restoreTables()).toContain('Project');
    expect(Object.values(await withClient(RESTORE_URL, countRows)).every((n) => n === 0)).toBe(true);

    await importInto(exp.file, { force: true });
    expect(await withClient(RESTORE_URL, countRows)).toEqual(await withClient(UNIT_TEST_DATABASE_URL, countRows));
  }, TIMEOUT);

  it('formats: [1] refuses a format 2 archive before changing anything', async () => {
    await seed();
    const exp = await exportSource();
    await expect(importInto(exp.file, { formats: [1] })).rejects.toThrow(/^Import step 1 [\s\S]*format 2/);
    expect(await restoreTables()).toEqual([]);
  }, TIMEOUT);

  it('needs webRoot or finishMigrations', async () => {
    await seed();
    const exp = await exportSource();
    await expect(importInto(exp.file, { webRoot: undefined })).rejects.toThrow(/webRoot[\s\S]*finishMigrations/);
    expect(await restoreTables()).toEqual([]);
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

  it('writes the archive readable only by its owner', async () => {
    await createTestProject();
    const exp = await exportSource();
    if (process.platform !== 'win32') expect((await fs.stat(exp.file)).mode & 0o777).toBe(0o600);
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
});

describe.skipIf(!target)('format 1 only', () => {
  it('formats: [2] refuses a format 1 archive', async () => {
    await seed();
    const archive = await exportFormat1();
    const attempt = importInto(archive, { formats: [2], pg: undefined });
    await expect(attempt).rejects.toBeInstanceOf(BackupError);
    await expect(attempt).rejects.toThrow(FORMAT1_REFUSAL);
    expect(await restoreTables()).toEqual([]);
  }, TIMEOUT);

  it('fails on a row-count mismatch when the backup was taken with the app stopped', async () => {
    await seed();
    const archive = await exportFormat1();
    const offline = await repack(archive, (dir) =>
      editManifest(dir, (m) => {
        m.liveExport = false;
        m.rowCounts.Project += 1;
      }),
    );

    await expect(importInto(offline)).rejects.toThrow(/^Import step 8 [\s\S]*Project: expected 2, got 1[\s\S]*--force/);
  }, TIMEOUT);

  it('fails when a table is missing, even for a live export', async () => {
    await seed();
    const archive = await exportFormat1();
    const ghost = await repack(archive, (dir) =>
      editManifest(dir, (m) => {
        expect(m.liveExport).toBe(true);
        m.rowCounts.GhostTable = 3;
      }),
    );

    await expect(importInto(ghost)).rejects.toThrow(
      /^Import step 8 [\s\S]*GhostTable: expected 3, got table missing[\s\S]*--force/,
    );
  }, TIMEOUT);

  it('--force refuses an unreadable dump before wiping the target', async () => {
    await seed();
    const archive = await exportFormat1();
    await importInto(archive);
    const before = await withClient(RESTORE_URL, countRows);
    // A dump pg_restore cannot read (e.g. made by a newer pg_dump) but with a matching checksum.
    const unreadable = await repack(archive, async (dir) => {
      const dump = path.join(dir, 'db.dump');
      await fs.writeFile(dump, 'PGDMP but not really a custom-format dump');
      const sum = await sha256File(dump);
      await editManifest(dir, (m) => {
        m.dbDump = sum;
      });
    });

    await expect(importInto(unreadable, { force: true })).rejects.toThrow(/^Import step 3 [\s\S]*pg_restore/);
    expect(await withClient(RESTORE_URL, countRows)).toEqual(before);
    expect(await fs.readdir(dstParent)).toEqual(['uploads']); // nothing moved aside
  }, TIMEOUT);
});
