import { existsSync, readFileSync, rmSync, mkdirSync, appendFileSync } from 'node:fs';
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

  const server = new EmbeddedPostgres({
    databaseDir: paths.pgData,
    user: DB_USER,
    password: DB_PASSWORD,
    port: usePort,
    persistent: true,
    onLog: log,
    onError: log,
  });

  if (!existsSync(join(paths.pgData, 'PG_VERSION'))) await server.initialise();
  removeStalePidFile(paths.pgData);
  await server.start();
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
