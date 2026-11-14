import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readlinkSync, realpathSync, rmSync, mkdirSync, appendFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const DB_NAME = 'screenspec';
const DB_USER = 'screenspec';
// The server listens on 127.0.0.1 only, so the password is not a secret.
const DB_PASSWORD = 'screenspec';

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
    const out = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' });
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

async function ensureDatabase(port) {
  const client = new pg.Client({
    host: '127.0.0.1', port, user: DB_USER, password: DB_PASSWORD, database: 'postgres',
  });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB_NAME]);
    if (!rowCount) await client.query(`CREATE DATABASE ${DB_NAME}`);
  } finally {
    await client.end();
  }
}

export async function startPostgres(paths, { port } = {}) {
  mkdirSync(paths.logs, { recursive: true });
  const logFile = join(paths.logs, 'postgres.log');
  const log = (m) => appendFileSync(logFile, String(m).endsWith('\n') ? String(m) : `${m}\n`);
  const usePort = port ?? (await freePort());

  const create = () =>
    new EmbeddedPostgres({
      databaseDir: paths.pgData,
      user: DB_USER,
      password: DB_PASSWORD,
      port: usePort,
      persistent: true,
      // Loopback TCP only: no ::1 listener, no unix socket.
      postgresFlags: ['-c', 'listen_addresses=127.0.0.1', '-c', 'unix_socket_directories='],
      onLog: log,
      onError: log,
    });

  let server = create();
  if (!existsSync(join(paths.pgData, 'PG_VERSION'))) await server.initialise();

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
    await ensureDatabase(usePort);
  } catch (e) {
    await server.stop().catch(() => {});
    throw e;
  }

  return {
    port: usePort,
    databaseUrl: `postgresql://${DB_USER}:${DB_PASSWORD}@127.0.0.1:${usePort}/${DB_NAME}`,
    stop: () => server.stop(),
  };
}
