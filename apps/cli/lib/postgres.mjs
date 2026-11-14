import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync, realpathSync, rmSync, mkdirSync, mkdtempSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const DB_NAME = 'screenspec';
const DB_USER = 'screenspec';
// What every install used before each got its own password (server.json dbPassword). The server
// listens on loopback, where any other OS user of the machine can reach it, so an install still
// on this one is moved to its own password on start.
const LEGACY_PASSWORD = 'screenspec';
// The launcher's own clients never use TLS (loopback), whatever PGSSLMODE the shell had.
const clientOptions = (port, password, database) => ({
  host: '127.0.0.1', port, user: DB_USER, password, database, ssl: false,
});

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function removeStalePidFile(pgData) {
  const file = join(pgData, 'postmaster.pid');
  if (!existsSync(file)) return;
  const pid = Number(readFileSync(file, 'utf8').split('\n')[0]);
  if (!Number.isInteger(pid) || !isAlive(pid)) rmSync(file, { force: true });
}

// A postmaster runs with its data directory as working directory.
function processCwd(pid) {
  try {
    if (process.platform === 'linux') return realpathSync(readlinkSync(`/proc/${pid}/cwd`));
    const out = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    });
    const line = out.split('\n').find((l) => l.startsWith('n'));
    return line ? realpathSync(line.slice(1)) : null;
  } catch {
    return null;
  }
}

/**
 * A launcher killed with SIGKILL leaves its postmaster running, and that postmaster's
 * postmaster.pid blocks every later start. Only call this while holding the launcher lock: then
 * a live postmaster serving this data directory belongs to no one and is shut down (fast
 * shutdown, SIGKILL after 15 s). A pid that is not a postmaster in this data directory, such as
 * one the OS reused after a reboot, is left alone.
 */
export async function stopOrphanedPostgres(paths) {
  const file = join(paths.pgData, 'postmaster.pid');
  if (!existsSync(file)) return false;
  const pid = Number(readFileSync(file, 'utf8').split('\n')[0]);
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return false;
  if (processCwd(pid) !== realpathSync(paths.pgData)) return false;
  process.kill(pid, 'SIGINT');
  const deadline = Date.now() + 15_000;
  while (isAlive(pid)) {
    if (Date.now() > deadline) {
      process.kill(pid, 'SIGKILL');
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return true;
}

const INVALID_PASSWORD = '28P01';

// Connects to the maintenance database with `password`; an install still on the legacy password
// is moved to `password` first.
async function connectAdmin(port, password) {
  const client = new pg.Client(clientOptions(port, password, 'postgres'));
  try {
    await client.connect();
    return client;
  } catch (err) {
    await client.end().catch(() => {});
    if (err.code !== INVALID_PASSWORD || password === LEGACY_PASSWORD) throw err;
  }
  const legacy = new pg.Client(clientOptions(port, LEGACY_PASSWORD, 'postgres'));
  try {
    await legacy.connect();
  } catch (err) {
    await legacy.end().catch(() => {});
    if (err.code !== INVALID_PASSWORD) throw err;
    throw new Error(
      'The database in pgdata/ does not accept the password in server.json (dbPassword). That ' +
        'password is made with the data home, so a server.json that was deleted or replaced cannot ' +
        'open this database: restore the old server.json.',
    );
  }
  try {
    await legacy.query(`ALTER ROLE ${DB_USER} PASSWORD ${legacy.escapeLiteral(password)}`);
  } finally {
    await legacy.end();
  }
  const client2 = new pg.Client(clientOptions(port, password, 'postgres'));
  await client2.connect();
  return client2;
}

async function ensureDatabase(port, password) {
  const client = await connectAdmin(port, password);
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB_NAME]);
    if (!rowCount) await client.query(`CREATE DATABASE ${DB_NAME}`);
  } finally {
    await client.end();
  }
}

// Runs fn with these environment variables in the launcher's own process.env, which
// embedded-postgres hands to initdb and postgres; puts the old values back afterwards.
async function withEnv(patch, fn) {
  const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, process.env[k]]));
  const apply = (vars) => {
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  apply(patch);
  try {
    return await fn();
  } finally {
    apply(saved);
  }
}

/**
 * Starts the embedded Postgres for this data home, initialising it on first use, and makes sure
 * the role's password is `password` (server.json dbPassword) and the database exists.
 */
export async function startPostgres(paths, { port, password } = {}) {
  if (!password) throw new Error('startPostgres needs the database password');
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  const logFile = join(paths.logs, 'postgres.log');
  const log = (m) => appendFileSync(logFile, String(m).endsWith('\n') ? String(m) : `${m}\n`);
  const usePort = port ?? (await freePort());

  const create = () =>
    new EmbeddedPostgres({
      databaseDir: paths.pgData,
      user: DB_USER,
      password,
      port: usePort,
      persistent: true,
      // A fixed encoding and locale, whatever the shell's LANG/LC_* say (initdb refuses a locale
      // the system does not have).
      initdbFlags: ['--encoding=UTF8', '--locale=C'],
      // Loopback TCP only: no ::1 listener, no unix socket.
      postgresFlags: ['-c', 'listen_addresses=127.0.0.1', '-c', 'unix_socket_directories='],
      onLog: log,
      onError: log,
    });

  let server = create();
  if (!existsSync(join(paths.pgData, 'PG_VERSION'))) {
    // embedded-postgres hands initdb the password in a file under os.tmpdir(), which is shared by
    // every user on Linux; a private directory in the data home keeps it to this user.
    mkdirSync(paths.home, { recursive: true, mode: 0o700 });
    const privateTmp = mkdtempSync(join(paths.home, '.initdb-'));
    try {
      await withEnv({ TMPDIR: privateTmp, LC_ALL: 'C' }, () => server.initialise());
    } finally {
      rmSync(privateTmp, { recursive: true, force: true });
    }
  }

  // After a SIGKILL the orphaned backends can still hold the shared memory
  // block for a moment, so retry the start with a short backoff (~5 s max).
  const deadline = Date.now() + 5000;
  for (let delay = 100; ; delay = Math.min(delay * 2, 1000)) {
    removeStalePidFile(paths.pgData);
    try {
      await server.start();
      break;
    } catch (e) {
      if (Date.now() + delay > deadline) throw e;
      await new Promise((r) => setTimeout(r, delay));
      server = create();
    }
  }
  try {
    await ensureDatabase(usePort, password);
  } catch (e) {
    await server.stop().catch(() => {});
    throw e;
  }

  return {
    port: usePort,
    databaseUrl: `postgresql://${DB_USER}:${encodeURIComponent(password)}@127.0.0.1:${usePort}/${DB_NAME}`,
    stop: () => server.stop(),
  };
}
