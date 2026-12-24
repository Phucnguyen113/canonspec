import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { homePaths } from '../lib/paths.mjs';
import {
  startPostgres,
  pgCtlArgs,
  initdbArgs,
  pgSafePath,
  windowsShortPath,
  stopWindowsPostgres,
  stopOrphanedPostgres,
} from '../lib/postgres.mjs';
import { migrate } from '../lib/migrate.mjs';
import { ensureLocalUserAndKey } from '../lib/local-user.mjs';
import { assertMode } from './helpers/mode.mjs';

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

// POSIX: a SIGKILLed postmaster. On Windows a killed launcher leaves Postgres running instead, which
// stopOrphanedPostgres handles through pg_ctl (tests below).
test('recovers from a stale postmaster.pid', { skip: process.platform === 'win32' ? 'POSIX signals' : false }, async () => {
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
    if (process.platform === 'win32') return; // no /tmp, and no socket directory by default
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
    assertMode(paths.pgData, 0o700);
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

test('windows Postgres stop falls back to killing the postmaster tree while pg_ctl status says it runs', async () => {
  const pgData = mkdtempSync(join(tmpdir(), 'ss-pgdata-'));
  writeFileSync(join(pgData, 'postmaster.pid'), '4242\nC:/data\n');
  const calls = [];
  const killed = [];
  await stopWindowsPostgres({
    pgData,
    pgCtl: 'pg_ctl.exe',
    run: (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status: args[0] === 'status' ? 0 : 1 }; },
    killTree: (pid) => killed.push(pid),
  });
  assert.equal(calls[0].cmd, 'pg_ctl.exe');
  assert.deepEqual(calls.map((c) => c.args[0]), ['stop', 'status']);
  assert.ok(calls.every((c) => c.opts.windowsHide === true));
  assert.deepEqual(killed, [4242]);
});

// I5: after a reboot the pid in a stale postmaster.pid may belong to any process.
test('windows Postgres stop kills nothing when pg_ctl status says no server runs', async () => {
  const pgData = mkdtempSync(join(tmpdir(), 'ss-pgdata-'));
  writeFileSync(join(pgData, 'postmaster.pid'), '4242\nC:/data\n');
  const actions = [];
  await stopWindowsPostgres({
    pgData,
    pgCtl: 'pg_ctl.exe',
    run: (cmd, args) => { actions.push(args[0]); return { status: args[0] === 'status' ? 3 : 1 }; },
    killTree: () => assert.fail('no kill expected'),
  });
  assert.deepEqual(actions, ['stop', 'status']);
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

test('initdbArgs mirrors embedded-postgres and keeps a data directory with spaces as one argument', () => {
  const pgData = 'C:\\Users\\Ada Lovelace\\.canonspec\\pgdata';
  const pwfile = 'C:\\Users\\Ada Lovelace\\.canonspec\\.initdb-x\\pwfile';
  assert.deepEqual(initdbArgs({ pgData, user: 'canonspec', pwfile }), [
    `--pgdata=${pgData}`,
    '--auth=password',
    '--username=canonspec',
    `--pwfile=${pwfile}`,
    '--lc-messages=C',
    '--encoding=UTF8',
    '--locale=C',
  ]);
});

// A fake Windows: initdb and pg_ctl are names, `run` records each spawnSync call. pg_ctl start
// fails, so startPostgres stops before it would connect to a server that is not there.
function fakeWindows({
  initdbResult = { status: 0, stdout: 'ok\n', stderr: '' },
  pgBin = { initdb: 'initdb.exe', pg_ctl: 'pg_ctl.exe' },
} = {}) {
  const calls = [];
  const run = (cmd, args, opts) => {
    const call = { cmd, args, opts };
    const isInitdb = cmd.endsWith('initdb.exe');
    if (isInitdb) {
      const pw = args.find((a) => a.startsWith('--pwfile=')).slice('--pwfile='.length);
      call.pwfile = pw;
      call.pwfileText = existsSync(pw) ? readFileSync(pw, 'utf8') : null;
    }
    calls.push(call);
    if (isInitdb) return initdbResult;
    return { status: 1 };
  };
  return { calls, run, pgBin };
}

// I1: embedded-postgres spawns initdb without windowsHide, so a console window opened.
test('on Windows initdb runs hidden, with the password in a private file removed afterwards', async () => {
  const paths = homePaths(tmpHome());
  const win = fakeWindows();
  await assert.rejects(
    startPostgres(paths, { password: PASSWORD, platform: 'win32', run: win.run, pgBin: win.pgBin, port: 5999 }),
    /pg_ctl start failed/,
  );
  const [initdb, start] = win.calls;
  assert.equal(initdb.cmd, 'initdb.exe');
  assert.equal(initdb.opts.windowsHide, true);
  assert.notEqual(initdb.opts.stdio, 'inherit');
  assert.equal(initdb.opts.env.LC_MESSAGES, 'C');
  assert.ok(initdb.pwfile.startsWith(join(paths.home, '.initdb-')), initdb.pwfile);
  assert.equal(initdb.pwfileText, `${PASSWORD}\n`);
  assert.equal(existsSync(initdb.pwfile), false);
  assert.deepEqual(initdb.args, initdbArgs({ pgData: paths.pgData, user: 'canonspec', pwfile: initdb.pwfile }));
  assert.match(readFileSync(join(paths.logs, 'postgres.log'), 'utf8'), /ok/);
  assert.equal(start.cmd, 'pg_ctl.exe');
  assert.equal(start.args[0], 'start');
  assert.equal(start.opts.windowsHide, true);
});

test('a failed Windows initdb names the log and leaves no password file', async () => {
  const paths = homePaths(tmpHome());
  const win = fakeWindows({ initdbResult: { status: 1, stdout: '', stderr: 'initdb: boom\n' } });
  const logFile = join(paths.logs, 'postgres.log');
  await assert.rejects(
    startPostgres(paths, { password: PASSWORD, platform: 'win32', run: win.run, pgBin: win.pgBin, port: 5999 }),
    (err) => err.message.includes('initdb failed') && err.message.includes(logFile),
  );
  assert.equal(win.calls.length, 1);
  assert.equal(existsSync(win.calls[0].pwfile), false);
  assert.match(readFileSync(logFile, 'utf8'), /initdb: boom/);
});

// I4: Postgres on Windows reads paths in the ANSI code page.
test('a non-ASCII data home on Windows is handed to initdb and pg_ctl by its short path', async () => {
  const paths = homePaths(join(tmpHome(), 'Nguyễn Văn A', '.canonspec'));
  const win = fakeWindows();
  const asked = [];
  const shortPath = (p) => {
    asked.push(p);
    return p.replace('Nguyễn Văn A', 'NGUYEN~1');
  };
  await assert.rejects(
    startPostgres(paths, { password: PASSWORD, platform: 'win32', run: win.run, pgBin: win.pgBin, port: 5999, shortPath }),
    /pg_ctl start failed/,
  );
  const short = (p) => p.replace('Nguyễn Văn A', 'NGUYEN~1');
  const [initdb, start] = win.calls;
  assert.ok(initdb.args.includes(`--pgdata=${short(paths.pgData)}`), initdb.args.join(' '));
  assert.ok(!initdb.args.join(' ').includes('Nguyễn'), initdb.args.join(' '));
  assert.equal(start.args[start.args.indexOf('-D') + 1], short(paths.pgData));
  assert.equal(start.args[start.args.indexOf('-l') + 1], join(short(paths.logs), 'postgres.log'));
  assert.ok(asked.includes(paths.pgData));
});

// The tools find postgres.exe and share/ from their own path, read in the ANSI code page too.
test('initdb and pg_ctl installed under a non-ASCII home are run by their short paths', async () => {
  const root = join(tmpHome(), 'Nguyễn Văn A', '.canonspec');
  const paths = homePaths(root);
  const binDir = join(paths.runtime, 'node_modules', '@embedded-postgres', 'windows-x64', 'native', 'bin');
  const win = fakeWindows({ pgBin: { initdb: join(binDir, 'initdb.exe'), pg_ctl: join(binDir, 'pg_ctl.exe') } });
  const short = (p) => p.replace('Nguyễn Văn A', 'NGUYEN~1');
  await assert.rejects(
    startPostgres(paths, { password: PASSWORD, platform: 'win32', run: win.run, pgBin: win.pgBin, port: 5999, shortPath: short }),
    /pg_ctl start failed/,
  );
  const [initdb, start] = win.calls;
  assert.equal(initdb.cmd, short(join(binDir, 'initdb.exe')));
  assert.equal(start.cmd, short(join(binDir, 'pg_ctl.exe')));
  for (const call of win.calls) assert.ok(!call.cmd.includes('Nguyễn'), call.cmd);
});

test('the Windows stop and orphan check run pg_ctl by its short path', async () => {
  const root = join(tmpHome(), 'Nguyễn Văn A', '.canonspec');
  const paths = homePaths(root);
  mkdirSync(paths.pgData, { recursive: true });
  const exe = join(paths.runtime, 'pg_ctl.exe');
  const short = (p) => p.replace('Nguyễn Văn A', 'NGUYEN~1');
  const cmds = [];
  const run = (cmd, args) => {
    cmds.push(cmd);
    return { status: 0 };
  };
  assert.equal(await stopOrphanedPostgres(paths, { platform: 'win32', run, pgCtl: exe, shortPath: short, killTree: () => assert.fail('no kill') }), true);
  await stopWindowsPostgres({ pgData: short(paths.pgData), run, pgCtl: exe, shortPath: short, killTree: () => assert.fail('no kill') });
  assert.ok(cmds.length >= 3);
  for (const cmd of cmds) assert.equal(cmd, short(exe));
});

test('a non-ASCII data home with no ASCII short path fails with a message that says what to do', async () => {
  const paths = homePaths(join(tmpHome(), 'Nguyễn Văn A', '.canonspec'));
  const win = fakeWindows();
  for (const shortPath of [() => null, (p) => p, () => { throw new Error('cmd failed'); }]) {
    await assert.rejects(
      startPostgres(paths, { password: PASSWORD, platform: 'win32', run: win.run, pgBin: win.pgBin, port: 5999, shortPath }),
      new Error(
        `Canonspec's local database cannot use the folder ${paths.pgData} because its name has characters Postgres on Windows cannot read. Install Canonspec in a folder with a plain ASCII path (for example C:\\canonspec): the setup skill does this when asked, or use a team server.`,
      ),
    );
  }
  assert.equal(win.calls.length, 0);
});

test('pgSafePath leaves an ASCII path alone and every path off Windows', () => {
  const never = () => assert.fail('no short-path lookup expected');
  assert.equal(pgSafePath('C:\\Users\\Ada Lovelace\\.canonspec\\pgdata', { platform: 'win32', shortPath: never }), 'C:\\Users\\Ada Lovelace\\.canonspec\\pgdata');
  assert.equal(pgSafePath('/home/nguyễn/.canonspec/pgdata', { platform: 'linux', shortPath: never }), '/home/nguyễn/.canonspec/pgdata');
});

test('windowsShortPath asks a hidden cmd.exe for the 8.3 name and reads its UTF-16 output', () => {
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { status: 0, stdout: Buffer.from('C:\\Users\\NGUYEN~1\\CANONS~1\\pgdata\r\n', 'utf16le') };
  };
  const long = 'C:\\Users\\Nguyễn Văn A\\.canonspec\\pgdata';
  assert.equal(windowsShortPath(long, { run, exists: () => true }), 'C:\\Users\\NGUYEN~1\\CANONS~1\\pgdata');
  assert.equal(calls[0].cmd, 'cmd.exe');
  assert.equal(calls[0].opts.windowsHide, true);
  assert.equal(calls[0].opts.windowsVerbatimArguments, true);
  assert.ok(calls[0].args.join(' ').includes(`"${long}"`));
  assert.ok(calls[0].args.includes('/u'));
  // Output that names no existing path (8.3 names off, a ? for an unmappable character) is no answer.
  assert.equal(windowsShortPath(long, { run, exists: () => false }), null);
  assert.equal(windowsShortPath(long, { run: () => ({ status: 1, stdout: Buffer.alloc(0) }), exists: () => true }), null);
});

test('the Windows orphan check reads a non-ASCII data home by its short path', async () => {
  const paths = homePaths(join(tmpHome(), 'Nguyễn', '.canonspec'));
  mkdirSync(paths.pgData, { recursive: true });
  const seen = [];
  await stopOrphanedPostgres(paths, {
    platform: 'win32',
    pgCtl: 'pg_ctl.exe',
    shortPath: (p) => p.replace('Nguyễn', 'NGUYEN~1'),
    run: (cmd, args) => { seen.push(args[2]); return { status: 3 }; },
  });
  assert.deepEqual(seen, [paths.pgData.replace('Nguyễn', 'NGUYEN~1')]);
});
