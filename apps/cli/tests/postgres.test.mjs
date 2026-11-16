import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { homePaths } from '../lib/paths.mjs';
import { startPostgres, pgCtlArgs, stopWindowsPostgres, stopOrphanedPostgres } from '../lib/postgres.mjs';
import { migrate } from '../lib/migrate.mjs';
import { ensureLocalUserAndKey } from '../lib/local-user.mjs';

const tmpHome = () => mkdtempSync(join(tmpdir(), 'ss-pg-'));
const REPO_MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../../web/prisma/migrations');
const PASSWORD = 'pg-test-password';

// Tries a password against the running server; resolves 'ok' or the Postgres error code.
async function tryPassword(port, password) {
  const client = new pg.Client({ host: '127.0.0.1', port, user: 'canonspec', password, database: 'canonspec', ssl: false });
  try {
    await client.connect();
    return 'ok';
  } catch (err) {
    return err.code ?? err.message;
  } finally {
    await client.end().catch(() => {});
  }
}

// Runs fn with these environment variables set (undefined removes one), then puts them back.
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

test('fresh init, then restart reuses the data dir', async () => {
  const paths = homePaths(tmpHome());
  const first = await startPostgres(paths, { password: PASSWORD });
  try {
    assert.match(first.databaseUrl, /^postgresql:\/\/canonspec:.*@127\.0\.0\.1:\d+\/canonspec$/);
  } finally {
    await first.stop();
  }
  assert.ok(existsSync(join(paths.pgData, 'PG_VERSION')));
  const t = Date.now();
  const second = await startPostgres(paths, { password: PASSWORD });
  try {
    assert.ok(Date.now() - t < 3000, `restart took ${Date.now() - t} ms`);
  } finally {
    await second.stop();
  }
});

test('recovers from a stale postmaster.pid', async () => {
  const paths = homePaths(tmpHome());
  const first = await startPostgres(paths, { password: PASSWORD });
  const pid = Number(readFileSync(join(paths.pgData, 'postmaster.pid'), 'utf8').split('\n')[0]);
  let second;
  try {
    process.kill(pid, 'SIGKILL');
    assert.ok(existsSync(join(paths.pgData, 'postmaster.pid')));
    second = await startPostgres(paths, { password: PASSWORD });
    assert.ok(second.port);
  } finally {
    if (second) await second.stop();
    else await first.stop().catch(() => {});
  }
});

test('listens on 127.0.0.1 only: ::1 is refused and there is no unix socket', async () => {
  const paths = homePaths(tmpHome());
  const server = await startPostgres(paths, { password: PASSWORD });
  try {
    const code = await new Promise((resolve) => {
      const sock = connect({ host: '::1', port: server.port });
      sock.once('connect', () => { sock.destroy(); resolve('connected'); });
      sock.once('error', (e) => resolve(e.code));
    });
    assert.ok(['ECONNREFUSED', 'EADDRNOTAVAIL'].includes(code), `::1 gave ${code}`);
    const { readdirSync } = await import('node:fs');
    assert.deepEqual(readdirSync('/tmp').filter((n) => n === `.s.PGSQL.${server.port}`), []);
  } finally {
    await server.stop();
  }
});

test('a new install gets the password it is given, in a data directory only its user can open', async () => {
  const paths = homePaths(tmpHome());
  const server = await startPostgres(paths, { password: PASSWORD });
  try {
    assert.equal(new URL(server.databaseUrl).password, PASSWORD);
    assert.equal(await tryPassword(server.port, PASSWORD), 'ok');
    assert.equal(await tryPassword(server.port, 'canonspec'), '28P01');
    assert.equal(statSync(paths.pgData).mode & 0o777, 0o700);
  } finally {
    await server.stop();
  }
});

// The launcher inherits whatever shell or harness started it.
test('PGSSLMODE=require and a broken locale in the environment do not stop the database stack', async () => {
  const paths = homePaths(tmpHome());
  await withEnv({ PGSSLMODE: 'require', LC_ALL: 'xx_XX.UTF-8', LANG: 'xx_XX.UTF-8' }, async () => {
    const server = await startPostgres(paths, { password: PASSWORD });
    try {
      const { applied } = await migrate(server.databaseUrl, REPO_MIGRATIONS);
      assert.ok(applied.length > 0);
      await ensureLocalUserAndKey(server.databaseUrl, 'xfs_test');
    } finally {
      await server.stop();
    }
  });
});

// server.json deleted or swapped while pgdata stayed: say so rather than a bare auth error.
test('a password the database does not know fails with a message that names server.json', async () => {
  const paths = homePaths(tmpHome());
  const first = await startPostgres(paths, { password: PASSWORD });
  await first.stop();
  await assert.rejects(startPostgres(paths, { password: 'another-password' }), /does not accept the password in server\.json/);
  // Nothing is left running: the next start with the right password works.
  const again = await startPostgres(paths, { password: PASSWORD });
  await again.stop();
});

test('pgCtlArgs keeps a data directory with spaces as one argument', () => {
  const pgData = 'C:\\Users\\Nguyễn Văn A\\.canonspec\\pgdata';
  for (const action of ['start', 'stop', 'status']) {
    assert.equal(pgCtlArgs(action, { pgData, port: 5432, logFile: 'x.log' })[1], '-D');
    assert.equal(pgCtlArgs(action, { pgData, port: 5432, logFile: 'x.log' })[2], pgData);
  }
  assert.deepEqual(pgCtlArgs('start', { pgData: 'd', port: 5433, logFile: 'l' }), [
    'start', '-D', 'd', '-w', '-t', '60', '-l', 'l', '-o', '-p 5433 -c listen_addresses=127.0.0.1',
  ]);
  assert.deepEqual(pgCtlArgs('stop', { pgData: 'd' }), ['stop', '-D', 'd', '-m', 'fast', '-w', '-t', '30']);
  assert.deepEqual(pgCtlArgs('status', { pgData: 'd' }), ['status', '-D', 'd']);
});

test('windows Postgres stop falls back to killing the postmaster tree', async () => {
  const pgData = mkdtempSync(join(tmpdir(), 'ss-pgdata-'));
  writeFileSync(join(pgData, 'postmaster.pid'), '4242\nC:/data\n');
  const calls = [];
  const killed = [];
  await stopWindowsPostgres({
    pgData,
    pgCtl: 'pg_ctl.exe',
    run: (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status: 1 }; },
    killTree: (pid) => killed.push(pid),
  });
  assert.equal(calls[0].cmd, 'pg_ctl.exe');
  assert.equal(calls[0].args[0], 'stop');
  assert.equal(calls[0].opts.windowsHide, true);
  assert.deepEqual(killed, [4242]);
});

test('windows orphan check stops only a running server', async () => {
  const home = mkdtempSync(join(tmpdir(), 'ss-orphan-'));
  const paths = homePaths(home);
  mkdirSync(paths.pgData, { recursive: true });
  for (const [status, expectStop] of [[3, false], [0, true]]) {
    const actions = [];
    const result = await stopOrphanedPostgres(paths, {
      platform: 'win32',
      pgCtl: 'pg_ctl.exe',
      run: (cmd, args) => { actions.push(args[0]); return { status: args[0] === 'status' ? status : 0 }; },
      killTree: () => assert.fail('no kill expected'),
    });
    assert.equal(result, expectStop);
    assert.deepEqual(actions, expectStop ? ['status', 'stop'] : ['status']);
  }
});
