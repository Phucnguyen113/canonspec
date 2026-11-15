// Import flow (spec "Luồng import" 1–12). Steps 1–5 only read: the archive is verified and the
// target checked before anything is changed. From step 6 on, a failure says what state the
// target was left in and how to recover (usually: re-run with --force).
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
import { diffRowCounts, findUnknownMigrations, parseManifest, type ManifestV1 } from './manifest';
import { assertDumpReadable, assertPgToolVersion, parseDatabaseUrl, runPgRestore, type PgTarget } from './pg-tools';

const execFileAsync = promisify(execFile);

export type ImportOptions = {
  archive: string;
  databaseUrl: string;
  uploadsRoot: string;
  migrationsDir: string;
  webRoot: string;
  pg: PgTarget;
  force: boolean;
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

async function readManifest(dir: string): Promise<ManifestV1> {
  let json: string;
  try {
    json = await fs.readFile(path.join(dir, 'manifest.json'), 'utf8');
  } catch {
    throw new BackupError('The archive has no manifest.json: it is not a Screen-Spec backup.');
  }
  const manifest = parseManifest(json);
  if (manifest.formatVersion !== 1) {
    throw new BackupError(
      `This import reads backup formatVersion 1 only; the archive is version ${manifest.formatVersion}. Use a matching Screen-Spec release to import it.`,
    );
  }
  return manifest;
}

async function verifyDump(dir: string, expected: ManifestV1['dbDump']): Promise<void> {
  const got = await sha256File(path.join(dir, 'db.dump')).catch(() => null);
  if (!got) throw new BackupError('The archive has no db.dump: it is incomplete. Re-copy the backup file and retry.');
  if (got.bytes !== expected.bytes || got.sha256 !== expected.sha256) {
    throw new BackupError(
      `db.dump checksum mismatch (expected ${expected.bytes} bytes, sha256 ${expected.sha256}; got ${got.bytes} bytes, sha256 ${got.sha256}). ` +
        'The backup file is corrupted or was modified; re-copy it (or re-run the export) and retry.',
    );
  }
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

export async function importInstance(o: ImportOptions): Promise<ImportResult> {
  const now = o.now ?? new Date();
  const log = o.log ?? (() => undefined);
  const url = o.databaseUrl;

  const staged = await step('Import step 1 (create temp directory)', () =>
    fs.mkdtemp(path.join(os.tmpdir(), 'screenspec-import-')),
  );
  try {
    log('Import 1/12: reading the archive and verifying checksums');
    const manifest = await step('Import step 1 (read and verify archive)', async () => {
      await unpackArchive(o.archive, staged);
      const m = await readManifest(staged);
      await verifyDump(staged, m.dbDump);
      await step('checksum verification of design images', () => verifyImages(path.join(staged, 'uploads'), m.uploads));
      return m;
    });

    log('Import 2/12: checking migration compatibility');
    await step('Import step 2 (check migrations)', async () => {
      const unknown = findUnknownMigrations(manifest.migrations, await migrationNames(o.migrationsDir));
      if (unknown.length > 0) {
        throw new BackupError(
          `the backup was made by newer code; it has migrations this code lacks: ${unknown.join(', ')}. Run \`git pull\` on this server first, then retry.`,
        );
      }
    });

    log('Import 3/12: checking the database, pg_restore version and that it can read the dump');
    const conn = await step('Import step 3 (check database, pg_restore version and dump)', async () => {
      const parsed = parseDatabaseUrl(url);
      const server = await withClient(url, serverVersion);
      await assertPgToolVersion(o.pg, 'pg_restore', server.major);
      // Catches e.g. a dump from a newer pg_dump before --force has wiped anything.
      await assertDumpReadable(o.pg, parsed, path.join(staged, 'db.dump'), manifest.postgresServerVersion);
      return parsed;
    });

    log('Import 4/12: checking the app is stopped');
    await step('Import step 4 (check the app is stopped)', async () => {
      const others = await withClient(url, otherConnectionCount);
      if (others > 0) {
        throw new BackupError(
          `${others} other connection(s) to the target database. Stop the app (\`sudo systemctl stop screen-spec\`) and any other clients, then retry.`,
        );
      }
    });

    log('Import 5/12: checking the target is empty');
    await step('Import step 5 (check the target is empty)', async () => {
      const tables = await withClient(url, listPublicTables);
      const uploadsInUse = (await isEmptyDir(o.uploadsRoot)) === false;
      if (o.force || (tables.length === 0 && !uploadsInUse)) return;
      const what = [
        tables.length > 0 ? `the database already has ${tables.length} table(s)` : null,
        uploadsInUse ? `${o.uploadsRoot} is not empty` : null,
      ].filter(Boolean);
      throw new BackupError(
        `${what.join(' and ')}. Re-run with --force to wipe the database and move the uploads directory aside (it is renamed, not deleted).`,
      );
    });

    // From here on the target is modified; every failure says what state it is in and how to recover.
    let uploadsBackup: string | null = null;
    const moved = () => (uploadsBackup ? ` The previous uploads directory was moved to ${uploadsBackup}.` : '');
    const modifying = <T>(name: string, fn: () => Promise<T>): Promise<T> =>
      step(
        name,
        fn,
        '\nThe target database and uploads directory may be partially imported. Fix the cause, then re-run the import with --force.' +
          moved(),
      );

    if (o.force) {
      log('Import 6/12: --force: moving uploads aside and resetting the database schema');
      // Move aside first: it can still refuse (a .bak name clash) while nothing has been destroyed.
      uploadsBackup = await step('Import step 6 (move uploads aside)', () => moveAside(o.uploadsRoot, now));
      if (uploadsBackup) log(`  previous uploads moved to ${uploadsBackup}`);
      await modifying('Import step 6 (reset database schema)', () => withClient(url, resetPublicSchema));
    }

    log('Import 7/12: restoring the database');
    await step(
      'Import step 7 (pg_restore)',
      () => runPgRestore(o.pg, conn, path.join(staged, 'db.dump')),
      '\npg_restore runs in a single transaction and was rolled back, so ' +
        (o.force ? 'the target database schema is empty (--force reset it).' : 'the target database is unchanged.') +
        moved() +
        ' Fix the cause, then re-run the import.',
    );

    log('Import 8/12: comparing row counts');
    const rowCountWarnings = await modifying('Import step 8 (compare row counts)', async () => {
      const diffs = diffRowCounts(manifest.rowCounts, await withClient(url, countRows));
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
    for (const w of rowCountWarnings) log(`  warning (live export): ${w}`);

    log('Import 9/12: installing design images');
    await modifying('Import step 9 (install design images)', () =>
      installUploads(path.join(staged, 'uploads'), o.uploadsRoot, now),
    );

    log('Import 10/12: applying newer migrations');
    await modifying('Import step 10 (prisma migrate deploy)', () => migrateDeploy(o.webRoot, url));

    log('Import 11/12: checking every design has an image');
    const missingImages = await step(
      'Import step 11 (check design images)',
      async () => missingDesignImages(await withClient(url, listDesigns), new Set(await listImageFiles(o.uploadsRoot))),
      '\nThe import itself completed; only this final check failed. Check that every design has its image under the uploads directory.',
    );
    for (const id of missingImages) log(`  warning: design ${id} has no image file`);
    if (missingImages.length > 0) {
      for (const w of manifest.warnings) log(`  already reported at export: ${w}`);
    }

    log('Import 12/12: done');
    return { rowCountWarnings, missingImages, uploadsBackup };
  } finally {
    await fs.rm(staged, { recursive: true, force: true });
  }
}
