// Import flow (spec "Luồng import" 1–12). Reads backup format 1 (pg_dump) and format 2 (one COPY
// file per table). The first steps only read: the archive is verified and the target checked
// before anything is changed. After that, a failure says what state the target was left in and
// how to recover (usually: re-run with --force).
import { execFile } from 'node:child_process';
import { readFileSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { sha256File, unpackArchive } from './archive';
import {
  countRows,
  listDesigns,
  listPublicTables,
  otherConnectionCount,
  resetPublicSchema,
  serverVersion,
  withClient,
} from './db-checks';
import { BackupError, step } from './errors';
import { installUploads, isEmptyDir, listImageFiles, missingDesignImages, moveAside, verifyImages } from './images';
import { loadTables } from './logical';
import {
  diffRowCounts,
  findUnknownMigrations,
  parseManifest,
  type Manifest,
  type ManifestV1,
  type ManifestV2,
} from './manifest';
import { applyMigrations } from './migrations';
import { assertDumpReadable, assertPgToolVersion, parseDatabaseUrl, runPgRestore, type PgTarget } from './pg-tools';

const execFileAsync = promisify(execFile);

export type BackupFormat = 1 | 2;

export type ImportOptions = {
  archive: string;
  databaseUrl: string;
  uploadsRoot: string;
  migrationsDir: string;
  /** Where `prisma migrate deploy` runs; only needed when finishMigrations is absent. */
  webRoot?: string;
  /** pg_restore for format 1 backups; format 2 needs no Postgres tools. */
  pg?: PgTarget;
  force: boolean;
  /** Backup formats this caller accepts (default both). */
  formats?: BackupFormat[];
  /** Applies the migrations newer than the backup's; default `prisma migrate deploy` in webRoot. */
  finishMigrations?: () => Promise<void>;
  /** What to do when the backup has migrations this code lacks (default: `git pull`). */
  newerCodeHint?: string;
  now?: Date;
  log?: (m: string) => void;
};
export type ImportResult = { rowCountWarnings: string[]; missingImages: string[]; uploadsBackup: string | null };

export const POST_IMPORT_CHECKLIST: string[] = [
  '`FIGMA_TOKEN_ENCRYPTION_KEY` phải giống server cũ (bắt buộc).',
  '`NEXTAUTH_SECRET` nên giống server cũ (không thì mọi người bị đăng xuất).',
  'Domain đổi → cập nhật callback URL của GitHub OAuth App, `NEXTAUTH_URL`, `MCP_ALLOWED_HOSTS`, và build lại Figma plugin với `FIGMA_PLUGIN_SERVER_URL` mới.',
  '`pnpm build` (nếu chưa) rồi `sudo systemctl start screen-spec`.',
];

const NEWER_CODE_HINT = 'Run `git pull` on this server first, then retry.';

const FORMAT_1_EXCLUDED =
  'This backup is format 1 (made with pg_dump by an older Screen-spec). Update the old server\'s code, run "pnpm instance:export" there again, and restore the new file.';

async function readManifest(dir: string): Promise<Manifest> {
  let json: string;
  try {
    json = await fs.readFile(path.join(dir, 'manifest.json'), 'utf8');
  } catch {
    throw new BackupError('The archive has no manifest.json: it is not a Screen-Spec backup.');
  }
  return parseManifest(json);
}

function assertFormatAccepted(manifest: Manifest, formats: BackupFormat[]): void {
  if (formats.includes(manifest.formatVersion)) return;
  if (manifest.formatVersion === 1) throw new BackupError(FORMAT_1_EXCLUDED);
  throw new BackupError(
    `This backup is format ${manifest.formatVersion}, which this import does not read (it reads format ${formats.join(' and ')}). Use a matching Screen-Spec release to import it.`,
  );
}

/** Checks one archive member against the manifest's size and sha256. */
async function verifyFile(dir: string, rel: string, expected: { sha256: string; bytes: number }): Promise<void> {
  const got = await sha256File(path.join(dir, ...rel.split('/'))).catch(() => null);
  if (!got) throw new BackupError(`The archive has no ${rel}: it is incomplete. Re-copy the backup file and retry.`);
  if (got.bytes !== expected.bytes || got.sha256 !== expected.sha256) {
    throw new BackupError(
      `${rel} checksum mismatch (expected ${expected.bytes} bytes, sha256 ${expected.sha256}; got ${got.bytes} bytes, sha256 ${got.sha256}). ` +
        'The backup file is corrupted or was modified; re-copy it (or re-run the export) and retry.',
    );
  }
}

async function verifyData(dir: string, m: Manifest): Promise<void> {
  if (m.formatVersion === 1) return verifyFile(dir, 'db.dump', m.dbDump);
  for (const t of m.tables) await verifyFile(dir, t.file, t);
}

async function migrationNames(dir: string): Promise<string[]> {
  return (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
}

function describeCount(n: number | null): string {
  return n === null ? 'table missing' : String(n);
}

/** The Prisma CLI's JS entry (package.json "bin") as installed for webRoot. Run with the current
 * node binary rather than `pnpm exec`, which execFile cannot start on Windows (pnpm.cmd). */
function prismaCliEntry(webRoot: string): string {
  let pkgFile: string;
  try {
    pkgFile = createRequire(path.join(webRoot, 'package.json')).resolve('prisma/package.json');
  } catch {
    throw new BackupError(`the Prisma CLI is not installed under ${webRoot}. Run \`pnpm install --frozen-lockfile\` first.`);
  }
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { bin?: string | Record<string, string> };
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.prisma;
  if (!bin) throw new BackupError(`${pkgFile} has no "bin" entry for prisma. Reinstall dependencies and retry.`);
  return path.join(path.dirname(pkgFile), bin);
}

export async function migrateDeploy(webRoot: string, databaseUrl: string): Promise<void> {
  const entry = prismaCliEntry(webRoot);
  try {
    await execFileAsync(process.execPath, [entry, 'migrate', 'deploy'], {
      cwd: webRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    // Never err.message: it repeats the command line. Prisma reports on stderr, sometimes stdout.
    const e = err as { stderr?: string; stdout?: string; code?: unknown };
    const detail = (e.stderr ?? '').trim() || (e.stdout ?? '').trim() || `exit code ${String(e.code)}`;
    throw new BackupError(`\`prisma migrate deploy\` failed: ${detail}`);
  }
}

// One import run: its options and what it has done to the target so far, so every failure
// message after the target is touched can say where things stand.
class Run {
  readonly o: ImportOptions;
  readonly url: string;
  readonly staged: string;
  readonly now: Date;
  readonly log: (m: string) => void;
  uploadsBackup: string | null = null;

  constructor(o: ImportOptions, staged: string) {
    this.o = o;
    this.url = o.databaseUrl;
    this.staged = staged;
    this.now = o.now ?? new Date();
    this.log = o.log ?? (() => undefined);
  }

  moved(): string {
    return this.uploadsBackup ? ` The previous uploads directory was moved to ${this.uploadsBackup}.` : '';
  }

  /** A step that runs after the target was changed: its failure says how to recover. */
  modifying<T>(name: string, fn: () => Promise<T>): Promise<T> {
    return step(
      name,
      fn,
      '\nThe target database and uploads directory may be partially imported. Fix the cause, then re-run the import with --force.' +
        this.moved(),
    );
  }

  async checkAppStopped(n: number): Promise<void> {
    this.log(`Import ${n}/12: checking the app is stopped`);
    await step(`Import step ${n} (check the app is stopped)`, async () => {
      const others = await withClient(this.url, otherConnectionCount);
      if (others > 0) {
        throw new BackupError(
          `${others} other connection(s) to the target database. Stop the app (\`sudo systemctl stop screen-spec\`) and any other clients, then retry.`,
        );
      }
    });
  }

  async checkTargetEmpty(n: number): Promise<void> {
    this.log(`Import ${n}/12: checking the target is empty`);
    await step(`Import step ${n} (check the target is empty)`, async () => {
      const tables = await withClient(this.url, listPublicTables);
      const uploadsInUse = (await isEmptyDir(this.o.uploadsRoot)) === false;
      if (this.o.force || (tables.length === 0 && !uploadsInUse)) return;
      const what = [
        tables.length > 0 ? `the database already has ${tables.length} table(s)` : null,
        uploadsInUse ? `${this.o.uploadsRoot} is not empty` : null,
      ].filter(Boolean);
      throw new BackupError(
        `${what.join(' and ')}. Re-run with --force to wipe the database and move the uploads directory aside (it is renamed, not deleted).`,
      );
    });
  }

  /** --force only: moves uploads aside, then empties the database schema. */
  async forceReset(n: number): Promise<void> {
    if (!this.o.force) return;
    this.log(`Import ${n}/12: --force: moving uploads aside and resetting the database schema`);
    // Move aside first: it can still refuse (a .bak name clash) while nothing has been destroyed.
    this.uploadsBackup = await step(`Import step ${n} (move uploads aside)`, () =>
      moveAside(this.o.uploadsRoot, this.now),
    );
    if (this.uploadsBackup) this.log(`  previous uploads moved to ${this.uploadsBackup}`);
    await this.modifying(`Import step ${n} (reset database schema)`, () => withClient(this.url, resetPublicSchema));
  }

  /** Steps 9–12, the same for both formats. */
  async finish(manifest: Manifest, rowCountWarnings: string[]): Promise<ImportResult> {
    this.log('Import 9/12: installing design images');
    await this.modifying('Import step 9 (install design images)', () =>
      installUploads(path.join(this.staged, 'uploads'), this.o.uploadsRoot, this.now),
    );

    this.log('Import 10/12: applying newer migrations');
    const { finishMigrations, webRoot } = this.o;
    if (finishMigrations) await this.modifying('Import step 10 (apply newer migrations)', finishMigrations);
    else await this.modifying('Import step 10 (prisma migrate deploy)', () => migrateDeploy(webRoot!, this.url));

    this.log('Import 11/12: checking every design has an image');
    const missingImages = await step(
      'Import step 11 (check design images)',
      async () =>
        missingDesignImages(await withClient(this.url, listDesigns), new Set(await listImageFiles(this.o.uploadsRoot))),
      '\nThe import itself completed; only this final check failed. Check that every design has its image under the uploads directory.',
    );
    for (const id of missingImages) this.log(`  warning: design ${id} has no image file`);
    if (missingImages.length > 0) {
      for (const w of manifest.warnings) this.log(`  already reported at export: ${w}`);
    }

    this.log('Import 12/12: done');
    return { rowCountWarnings, missingImages, uploadsBackup: this.uploadsBackup };
  }
}

// Format 1: pg_restore of one pg_dump file. Unchanged from before format 2.
async function importFormat1(r: Run, manifest: ManifestV1): Promise<ImportResult> {
  const dump = path.join(r.staged, 'db.dump');

  r.log('Import 3/12: checking the database, pg_restore version and that it can read the dump');
  const { conn, pg } = await step('Import step 3 (check database, pg_restore version and dump)', async () => {
    const target = r.o.pg;
    if (!target) {
      throw new BackupError('restoring a format 1 backup needs pg_restore, and this import was not given one.');
    }
    const parsed = parseDatabaseUrl(r.url);
    const server = await withClient(r.url, serverVersion);
    await assertPgToolVersion(target, 'pg_restore', server.major);
    // Catches e.g. a dump from a newer pg_dump before --force has wiped anything.
    await assertDumpReadable(target, parsed, dump, manifest.postgresServerVersion);
    return { conn: parsed, pg: target };
  });

  await r.checkAppStopped(4);
  await r.checkTargetEmpty(5);
  await r.forceReset(6);

  r.log('Import 7/12: restoring the database');
  await step(
    'Import step 7 (pg_restore)',
    () => runPgRestore(pg, conn, dump),
    '\npg_restore runs in a single transaction and was rolled back, so ' +
      (r.o.force ? 'the target database schema is empty (--force reset it).' : 'the target database is unchanged.') +
      r.moved() +
      ' Fix the cause, then re-run the import.',
  );

  r.log('Import 8/12: comparing row counts');
  const rowCountWarnings = await r.modifying('Import step 8 (compare row counts)', async () => {
    const diffs = diffRowCounts(manifest.rowCounts, await withClient(r.url, countRows));
    const lines = diffs.map((d) => `${d.table}: expected ${describeCount(d.expected)}, got ${describeCount(d.actual)}`);
    // A live export explains changed counts, never a table present on only one side.
    const tableMismatch = diffs.some((d) => d.expected === null || d.actual === null);
    if (tableMismatch) {
      throw new BackupError(
        `the tables differ from the manifest:\n${lines.join('\n')}\nThe restore is incomplete; check the backup file.`,
      );
    }
    if (lines.length > 0 && !manifest.liveExport) {
      throw new BackupError(
        `row counts differ from the manifest, and the backup was taken with the app stopped:\n${lines.join('\n')}\nThe restore is incomplete; check the backup file.`,
      );
    }
    return lines;
  });
  for (const w of rowCountWarnings) r.log(`  warning (live export): ${w}`);

  return r.finish(manifest, rowCountWarnings);
}

// Format 2: recreate the backup's exact schema from its migrations, load the COPY files, check
// every table's row count (the dump was one snapshot, so they must match exactly), then migrate
// forward. Needs no Postgres client tools.
async function importFormat2(r: Run, manifest: ManifestV2): Promise<ImportResult> {
  await r.checkAppStopped(3);
  await r.checkTargetEmpty(4);
  await r.forceReset(5);

  r.log(`Import 6/12: creating the backup's database schema (${manifest.migrations.length} migrations)`);
  await step(
    "Import step 6 (create the backup's schema)",
    () => withClient(r.url, (c) => applyMigrations(c, r.o.migrationsDir, manifest.migrations)),
    "\nThe target database may hold part of the backup's schema and no data." +
      r.moved() +
      ' Fix the cause, then re-run the import with --force.',
  );

  r.log(`Import 7/12: loading ${manifest.tables.length} tables`);
  await step(
    'Import step 7 (load tables)',
    () => withClient(r.url, (c) => loadTables(c, path.join(r.staged, 'data'), manifest.tables)),
    "\nThe load was rolled back: the target database has the backup's schema but no data." +
      r.moved() +
      ' Fix the cause, then re-run the import with --force.',
  );

  r.log('Import 8/12: comparing row counts');
  await r.modifying('Import step 8 (compare row counts)', async () => {
    const expected = Object.fromEntries(manifest.tables.map((t) => [t.name, t.rows]));
    const diffs = diffRowCounts(expected, await withClient(r.url, countRows));
    if (diffs.length === 0) return;
    const lines = diffs.map((d) => `${d.table}: expected ${describeCount(d.expected)}, got ${describeCount(d.actual)}`);
    throw new BackupError(
      `row counts differ from the manifest:\n${lines.join('\n')}\nThe restore is incomplete; check the backup file.`,
    );
  });

  return r.finish(manifest, []);
}

export async function importInstance(o: ImportOptions): Promise<ImportResult> {
  if (!o.finishMigrations && !o.webRoot) {
    throw new BackupError('importInstance needs webRoot (to run `prisma migrate deploy`) or finishMigrations.');
  }
  const formats = o.formats ?? [1, 2];
  const log = o.log ?? (() => undefined);

  const staged = await step('Import step 1 (create temp directory)', () =>
    fs.mkdtemp(path.join(os.tmpdir(), 'screenspec-import-')),
  );
  try {
    log('Import 1/12: reading the archive and verifying checksums');
    const manifest = await step('Import step 1 (read and verify archive)', async () => {
      await unpackArchive(o.archive, staged);
      const m = await readManifest(staged);
      assertFormatAccepted(m, formats);
      await verifyData(staged, m);
      await step('checksum verification of design images', () => verifyImages(path.join(staged, 'uploads'), m.uploads));
      return m;
    });

    log('Import 2/12: checking migration compatibility');
    await step('Import step 2 (check migrations)', async () => {
      const unknown = findUnknownMigrations(manifest.migrations, await migrationNames(o.migrationsDir));
      if (unknown.length > 0) {
        throw new BackupError(
          `the backup was made by newer code; it has migrations this code lacks: ${unknown.join(', ')}. ${o.newerCodeHint ?? NEWER_CODE_HINT}`,
        );
      }
    });

    const run = new Run(o, staged);
    return manifest.formatVersion === 1 ? await importFormat1(run, manifest) : await importFormat2(run, manifest);
  } finally {
    await fs.rm(staged, { recursive: true, force: true });
  }
}
