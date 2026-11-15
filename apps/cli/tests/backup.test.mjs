import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { bundleBackup } from '../scripts/bundle-backup.mjs';
import { runBackup, runRestore } from '../lib/backup.mjs';
import { embeddedDatabaseUrl } from '../lib/db-url.mjs';
import { ensureSecrets } from '../lib/launcher.mjs';
import { migrate } from '../lib/migrate.mjs';
import { homePaths } from '../lib/paths.mjs';
import { startPostgres } from '../lib/postgres.mjs';
import { acquireLock, ensurePrivateDirs, readState, writeState } from '../lib/state.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '..');
const MIGRATIONS = join(CLI, '../web/prisma/migrations');
const IMAGE = 'screen-1/design-1.png';

const temps = [];
const tmp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

// A stand-in for dist/: the bundle, migrations/ and a node_modules link through which the bundle
// finds pg (left external, as in the package).
let distDir;
let bundle;
let bundledInputs;
before(async () => {
  distDir = tmp('ss-bundle-');
  symlinkSync(join(CLI, 'node_modules'), join(distDir, 'node_modules'));
  symlinkSync(MIGRATIONS, join(distDir, 'migrations'));
  bundledInputs = await bundleBackup(join(distDir, 'backup.mjs'));
  bundle = () => import(pathToFileURL(join(distDir, 'backup.mjs')).href);
});

const running = [];
after(async () => {
  for (const db of running) await db.stop().catch(() => {});
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

async function query(databaseUrl, sql, params) {
  const client = new pg.Client({ connectionString: databaseUrl, ssl: false });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows;
  } finally {
    await client.end();
  }
}

// The database of a stopped home, started just to look at it.
async function inspect(paths, fn) {
  const db = await startPostgres(paths, { password: readState(paths).dbPassword });
  try {
    return await fn(db.databaseUrl);
  } finally {
    await db.stop();
  }
}

const tables = (url) => query(url, "SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
const projectNames = async (url) => (await query(url, 'SELECT name FROM "Project" ORDER BY name')).map((r) => r.name);

// A data home as the launcher leaves it: secrets, a migrated database holding one project, one
// upload. The database keeps running (server.json pgPort names it) until stop().
async function homeWithData(projectName, imageBytes = 'png-bytes') {
  const paths = homePaths(tmp('ss-backup-home-'));
  ensurePrivateDirs(paths);
  const { dbPassword } = ensureSecrets(paths);
  const db = await startPostgres(paths, { password: dbPassword });
  running.push(db);
  await migrate(db.databaseUrl, MIGRATIONS);
  await query(db.databaseUrl, 'INSERT INTO "Project" (id, name) VALUES ($1, $2)', [`p-${projectName}`, projectName]);
  mkdirSync(join(paths.uploads, dirname(IMAGE)), { recursive: true });
  writeFileSync(join(paths.uploads, IMAGE), imageBytes);
  writeState(paths, { pgPort: db.port });
  return { paths, db };
}

const quiet = () => {};
// The local server is "running": the embedded Postgres the test started stands in for it.
const serverUp = async () => ({ port: 1, key: 'k', pid: process.pid });

async function backupOf(paths) {
  const printed = [];
  const result = await runBackup({ paths, outDir: tmp('ss-backup-out-'), team: null, version: '0.0.0-test', ensure: serverUp, print: (l) => printed.push(l), bundle });
  return { ...result, printed };
}

function restore(paths, archive, options = {}) {
  const printed = [];
  const done = runRestore({ paths, archive, force: false, distDir, team: null, print: (l) => printed.push(l), bundle, ...options });
  return { done, printed };
}

// A .tar.gz holding manifest.json and the given extra files.
function archiveOf(manifest, files = {}) {
  const dir = tmp('ss-fixture-');
  const content = join(dir, 'content');
  mkdirSync(join(content, 'uploads'), { recursive: true });
  mkdirSync(join(content, 'data'), { recursive: true });
  writeFileSync(join(content, 'manifest.json'), JSON.stringify(manifest));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(content, name), text);
  const file = join(dir, 'fixture.tar.gz');
  execFileSync('tar', ['-czf', file, '-C', content, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return file;
}

test('the bundle carries the backup library and its dependencies, pg left external', () => {
  assert.ok(bundledInputs.some((p) => /node_modules\/\.pnpm\/zod@/.test(p)), 'zod');
  assert.ok(bundledInputs.some((p) => /node_modules\/\.pnpm\/pg-copy-streams@/.test(p)), 'pg-copy-streams');
  assert.ok(!bundledInputs.some((p) => /node_modules\/\.pnpm\/pg@/.test(p)), 'pg is not bundled');
});

test('embeddedDatabaseUrl is the URL startPostgres gives', async () => {
  const { paths, db } = await homeWithData('url');
  assert.equal(embeddedDatabaseUrl(db.port, readState(paths).dbPassword), db.databaseUrl);
  assert.equal(embeddedDatabaseUrl(5432, 'a/b c'), 'postgresql://screenspec:a%2Fb%20c@127.0.0.1:5432/screenspec');
});

test('backup then restore into a fresh home', async () => {
  const a = await homeWithData('Alpha');
  const { file, bytes, printed } = await backupOf(a.paths);
  assert.match(file, /screenspec-backup-\d{8}-\d{6}\.tar\.gz$/);
  assert.equal(statSync(file).size, bytes);
  assert.match(printed[0], new RegExp(`^Backup written: ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(\\d+(\\.\\d)? (B|KB|MB|GB)\\)$`));
  assert.equal(printed.filter((l) => l === 'It holds every spec, design image and sign-in record: keep it private.').length, 1);

  const b = homePaths(tmp('ss-restore-home-'));
  const { done, printed: restored } = restore(b, file);
  await done;
  assert.equal(readFileSync(join(b.uploads, IMAGE), 'utf8'), 'png-bytes');
  assert.equal(statSync(b.uploads).mode & 0o777, 0o700);
  assert.deepEqual(await inspect(b, projectNames), ['Alpha']);
  const text = restored.join('\n');
  assert.match(text, /screen-spec start/);
  assert.match(text, /reconnect Figma/);
  assert.match(text, /sign in again/);
  assert.ok(!existsSync(b.lockFile), 'the lock is released');
});

test('restore refuses while a launcher holds the lock', async () => {
  const paths = homePaths(tmp('ss-restore-locked-'));
  const lock = acquireLock(paths);
  try {
    const { done } = restore(paths, archiveOf({}));
    await assert.rejects(done, { message: 'Stop the server first: screen-spec stop' });
    assert.ok(!existsSync(paths.stateFile), 'no server.json was written');
    assert.ok(!existsSync(paths.pgData), 'no database was created');
    assert.ok(!existsSync(paths.uploads), 'no uploads directory was created');
  } finally {
    lock.release();
  }
});

test('restore refuses a format 1 archive', async () => {
  const paths = homePaths(tmp('ss-restore-v1-'));
  const empty = '';
  const manifest = {
    formatVersion: 1,
    createdAt: new Date().toISOString(),
    postgresServerVersion: '17.0',
    liveExport: false,
    migrations: [],
    rowCounts: {},
    dbDump: { sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', bytes: 0 },
    uploads: [],
    warnings: [],
  };
  const { done } = restore(paths, archiveOf(manifest, { 'db.dump': empty }));
  await assert.rejects(
    done,
    /This backup is format 1 \(made with pg_dump by an older Screen-spec\)\. Update the old server's code, run "pnpm instance:export" there again, and restore the new file\./,
  );
  assert.ok(!existsSync(paths.lockFile), 'the lock is released');
});

test('restore refuses a backup with unknown migrations and leaves the target empty', async () => {
  const paths = homePaths(tmp('ss-restore-future-'));
  const manifest = {
    formatVersion: 2,
    createdAt: new Date().toISOString(),
    postgresServerVersion: '18.0',
    migrations: ['29990101000000_future'],
    tables: [],
    uploads: [],
    warnings: [],
  };
  const { done } = restore(paths, archiveOf(manifest));
  await assert.rejects(done, (err) => {
    assert.match(err.message, /29990101000000_future\. Run "screen-spec upgrade" first, then retry\./);
    assert.doesNotMatch(err.message, /git pull/);
    return true;
  });
  assert.deepEqual(await inspect(paths, tables), []);
  assert.deepEqual(readdirSync(paths.uploads), []);
});

test('restore into a non-empty home needs --force', async () => {
  const a = await homeWithData('FromBackup', 'backup-image');
  const { file } = await backupOf(a.paths);
  const b = await homeWithData('AlreadyHere', 'old-image');
  await b.db.stop();

  const refused = restore(b.paths, file);
  await assert.rejects(refused.done, /--force/);
  assert.deepEqual(await inspect(b.paths, projectNames), ['AlreadyHere']);
  assert.equal(readFileSync(join(b.paths.uploads, IMAGE), 'utf8'), 'old-image');

  const forced = restore(b.paths, file, { force: true });
  await forced.done;
  assert.deepEqual(await inspect(b.paths, projectNames), ['FromBackup']);
  assert.equal(readFileSync(join(b.paths.uploads, IMAGE), 'utf8'), 'backup-image');
  const moved = readdirSync(b.paths.home).filter((n) => n.startsWith('uploads.bak-'));
  assert.equal(moved.length, 1);
  assert.equal(readFileSync(join(b.paths.home, moved[0], IMAGE), 'utf8'), 'old-image');
  assert.match(forced.printed.join('\n'), new RegExp(`moved to .*${moved[0]}`));
});

test('backup file is mode 0600', async () => {
  const { paths, db } = await homeWithData('Private');
  const { file } = await runBackup({ paths, outDir: tmp('ss-backup-out-'), databaseUrl: db.databaseUrl, print: quiet, bundle });
  assert.equal(statSync(file).mode & 0o777, 0o600);
});
