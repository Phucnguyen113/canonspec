// `screen-spec backup` and `screen-spec restore`: the web app's instance backup (format 2, one
// COPY file per table plus the design images), bundled as dist/backup.mjs. Backup reads a running
// server's database; restore needs the server stopped and holds the launcher lock throughout, so
// no server starts on a half-restored home.
//
// The bundle and postgres.mjs are imported inside the functions: embedded-postgres installs
// exit-hook (SIGINT, SIGTERM, beforeExit) in any process that imports it, and only restore
// starts a database itself.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ensureServer } from './bridge.mjs';
import { embeddedDatabaseUrl } from './db-url.mjs';
import { ensureSecrets } from './launcher.mjs';
import { serverStatus } from './server-control.mjs';
import { acquireLock, ensurePrivateDirs, readState } from './state.mjs';

const KEEP_PRIVATE = 'It holds every spec, design image and sign-in record: keep it private.';
const NEWER_CODE_HINT = 'Run "screen-spec upgrade" first, then retry.';

async function loadBundle() {
  try {
    return await import('../dist/backup.mjs');
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' || !String(err.message).includes('backup.mjs')) throw err;
    throw new Error('dist/backup.mjs is missing: run "pnpm --filter screen-spec build" first.');
  }
}

function formatSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return unit === 0 ? `${size} B` : `${size.toFixed(1)} ${units[unit]}`;
}

// The database of the running server, starting the local one when it is not running. A team
// server is systemd's to start.
async function runningDatabaseUrl({ paths, team, version, ensure, status }) {
  if (team) {
    if (!(await status(paths)).running) {
      throw new Error('The team server is not running. Start it: sudo systemctl start screen-spec-team');
    }
  } else {
    await ensure(paths, { version });
  }
  if (team?.databaseUrl) return team.databaseUrl;
  const { pgPort, dbPassword } = readState(paths) ?? {};
  if (!pgPort || !dbPassword) {
    throw new Error('server.json does not name the running server\'s database. Restart the server (screen-spec stop, then screen-spec start) and retry.');
  }
  return embeddedDatabaseUrl(pgPort, dbPassword);
}

/**
 * Writes a backup of the running server's data (database and design images) into `outDir`,
 * mode 0600. `databaseUrl` names a database that is already up and skips the server check.
 */
export async function runBackup({
  paths,
  outDir = process.cwd(),
  team = null,
  databaseUrl,
  version,
  print = console.log,
  ensure = ensureServer,
  status = serverStatus,
  bundle = loadBundle,
}) {
  const url = databaseUrl ?? (await runningDatabaseUrl({ paths, team, version, ensure, status }));
  const { exportInstance } = await bundle();
  const { file, bytes } = await exportInstance({ databaseUrl: url, uploadsRoot: paths.uploads, outDir: resolve(outDir) });
  print(`Backup written: ${file} (${formatSize(bytes)})`);
  print(KEEP_PRIVATE);
  return { file, bytes };
}

// The database restore writes into: the team's own when it names one, else this home's embedded
// Postgres, started here (the caller holds the launcher lock, so nothing else serves it).
async function startDatabase({ paths, team }) {
  if (team?.databaseUrl) return { databaseUrl: team.databaseUrl, stop: async () => {} };
  const { dbPassword } = ensureSecrets(paths);
  const { startPostgres, stopOrphanedPostgres } = await import('./postgres.mjs');
  await stopOrphanedPostgres(paths);
  const db = await startPostgres(paths, { password: dbPassword }).catch((err) => {
    // embedded-postgres rejects with undefined when the server will not start.
    throw err instanceof Error ? err : new Error(`Postgres did not start; see ${join(paths.logs, 'postgres.log')}`);
  });
  return { databaseUrl: db.databaseUrl, stop: () => db.stop() };
}

/**
 * Replaces this home's data with a format 2 backup. Refuses while a server runs. Without `force`
 * it refuses a home that already has data; with it the database is emptied and the uploads
 * directory renamed aside (never deleted). Migrations newer than the backup's are left to the
 * launcher's next start.
 */
export async function runRestore({
  paths,
  archive,
  force = false,
  distDir,
  team = null,
  print = console.log,
  startDb = startDatabase,
  bundle = loadBundle,
}) {
  const file = resolve(archive);
  if (!existsSync(file)) throw new Error(`${file} does not exist.`);
  const stopFirst = team
    ? 'Stop the server first: sudo systemctl stop screen-spec-team'
    : 'Stop the server first: screen-spec stop';
  const lock = acquireLock(paths);
  if (!lock) throw new Error(stopFirst);
  let result;
  try {
    const { importInstance } = await bundle();
    ensurePrivateDirs(paths);
    const db = await startDb({ paths, team });
    try {
      result = await importInstance({
        archive: file,
        databaseUrl: db.databaseUrl,
        uploadsRoot: paths.uploads,
        migrationsDir: join(distDir, 'migrations'),
        formats: [2],
        finishMigrations: async () => {},
        newerCodeHint: NEWER_CODE_HINT,
        force,
      });
    } finally {
      await db.stop();
    }
    // The restored uploads directory was put in place by a rename, with the staging copy's mode.
    ensurePrivateDirs(paths);
  } finally {
    lock.release();
  }

  print(`Restored ${file}.`);
  if (result.uploadsBackup) print(`The previous uploads directory was moved to ${result.uploadsBackup}.`);
  for (const warning of result.rowCountWarnings) print(`Warning: ${warning}`);
  if (result.missingImages.length) {
    print(`Warning: ${result.missingImages.length} design(s) have no image file: ${result.missingImages.join(', ')}`);
  }
  print('Next:');
  print(`  - Start the server: ${team ? 'sudo systemctl start screen-spec-team' : 'screen-spec start'}`);
  print("  - Figma tokens saved on another server were encrypted with that server's key, so their owners reconnect Figma.");
  print('  - People signed in on another server sign in again.');
}
