import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, statSync, utimesSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homePaths, canonspecHome } from '../lib/paths.mjs';
import {
  readState,
  writeState,
  acquireLock,
  compareVersions,
  ensurePrivateDirs,
  liveLockHolder,
  packageVersion,
  parseProcStatStartTime,
  processIdentity,
} from '../lib/state.mjs';
import { assertMode } from './helpers/mode.mjs';

const tmpHome = () => mkdtempSync(join(tmpdir(), 'ss-home-'));

test('state file is written 0600 and merged', () => {
  const paths = homePaths(tmpHome());
  assert.equal(readState(paths), null);
  writeState(paths, { version: '0.1.0', port: 3911, key: 'k' });
  writeState(paths, { pid: 42 });
  assert.deepEqual(readState(paths), { version: '0.1.0', port: 3911, key: 'k', pid: 42 });
  assertMode(paths.stateFile, 0o600);
});

test('second acquireLock returns null while the first holds it', () => {
  const paths = homePaths(tmpHome());
  const first = acquireLock(paths);
  assert.ok(first);
  assert.equal(acquireLock(paths), null);
  first.release();
  assert.ok(acquireLock(paths));
});

test('a lock held by a dead pid is taken over', () => {
  const paths = homePaths(tmpHome());
  writeFileSync(paths.lockFile, '999999');
  assert.ok(acquireLock(paths));
});

// A power loss can leave launcher.lock empty. Every lock is complete when it appears (a hard link
// of a fully written file), so one that names no pid and is not brand new is junk.
for (const [label, content] of [['empty', ''], ['unparseable', 'garbage\n']]) {
  test(`an old ${label} lock is taken over`, () => {
    const paths = homePaths(tmpHome());
    writeFileSync(paths.lockFile, content);
    const old = new Date(Date.now() - 60_000);
    utimesSync(paths.lockFile, old, old);
    const lock = acquireLock(paths);
    assert.ok(lock);
    assert.equal(liveLockHolder(paths), process.pid);
    lock.release();
  });
}

test('a brand-new unparseable lock is left alone', () => {
  const paths = homePaths(tmpHome());
  writeFileSync(paths.lockFile, '');
  assert.equal(acquireLock(paths), null);
  assert.equal(readFileSync(paths.lockFile, 'utf8'), '');
});

// Several processes call acquireLock at the same instant, against no lock and against a stale one.
// Exactly one may win each round. Every contender stays alive until all have tried (the parent then
// closes their stdin): a lock whose winner has exited is free to take, and on Windows, where an
// identity costs a PowerShell run, contenders finish seconds apart.
test('processes racing for the lock get exactly one winner', async () => {
  const lib = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib');
  const stateUrl = pathToFileURL(join(lib, 'state.mjs')).href;
  const pathsUrl = pathToFileURL(join(lib, 'paths.mjs')).href;
  for (let round = 0; round < 10; round++) {
    const paths = homePaths(tmpHome());
    if (round % 2) writeFileSync(paths.lockFile, '999999');
    const goAt = Date.now() + 400;
    const script = `
      import { acquireLock } from ${JSON.stringify(stateUrl)};
      import { homePaths } from ${JSON.stringify(pathsUrl)};
      const paths = homePaths(${JSON.stringify(paths.home)});
      while (Date.now() < ${goAt}) {}
      process.stdout.write(acquireLock(paths) ? 'won' : 'lost');
      process.stdin.resume();
    `;
    const children = Array.from({ length: 8 }, () => spawn(process.execPath, ['--input-type=module', '-e', script]));
    const results = await Promise.all(
      children.map((child) => new Promise((resolve) => {
        let out = '';
        child.stdout.on('data', (c) => {
          out += c;
          if (out === 'won' || out === 'lost') resolve(out);
        });
        child.stderr.on('data', (c) => (out += c));
        child.once('close', () => resolve(out)); // crashed before an answer
      })),
    );
    await Promise.all(children.map((child) => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
      child.stdin.end();
    })));
    assert.equal(results.filter((r) => r === 'won').length, 1, `round ${round}: ${results.join(', ')}`);
    assert.ok(results.every((r) => r === 'won' || r === 'lost'), results.join('\n'));
  }
});

test('release leaves a lock that is no longer ours', () => {
  const paths = homePaths(tmpHome());
  const lock = acquireLock(paths);
  writeFileSync(paths.lockFile, '999999');
  lock.release();
  assert.equal(readFileSync(paths.lockFile, 'utf8'), '999999');
});

// The lock records when its holder started. After a reboot the pid it names can belong to an
// unrelated live process; that must not hold the lock.
test('a lock naming a pid now used by an unrelated process is taken over', async () => {
  const paths = homePaths(tmpHome());
  const unrelated = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  try {
    // Same identity scheme as this platform records, different process.
    const scheme = processIdentity(unrelated.pid).split(':')[0];
    writeFileSync(paths.lockFile, `${unrelated.pid}\n${scheme}:someone-else\n`);
    assert.equal(liveLockHolder(paths), null);
    const lock = acquireLock(paths);
    assert.ok(lock);
    assert.equal(liveLockHolder(paths), process.pid);
    lock.release();
  } finally {
    unrelated.kill();
  }
});

test('a lock held by another live launcher is respected', async () => {
  const paths = homePaths(tmpHome());
  const lib = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib');
  const script = `
    import { acquireLock } from ${JSON.stringify(pathToFileURL(join(lib, 'state.mjs')).href)};
    import { homePaths } from ${JSON.stringify(pathToFileURL(join(lib, 'paths.mjs')).href)};
    process.stdout.write(acquireLock(homePaths(${JSON.stringify(paths.home)})) ? 'held' : 'refused');
    setTimeout(() => {}, 30_000);
  `;
  const holder = spawn(process.execPath, ['--input-type=module', '-e', script]);
  const exited = new Promise((r) => holder.once('exit', r));
  try {
    const first = await new Promise((r) => holder.stdout.once('data', (c) => r(String(c))));
    assert.equal(first, 'held');
    assert.equal(liveLockHolder(paths), holder.pid);
    assert.equal(acquireLock(paths), null);
  } finally {
    holder.kill('SIGKILL');
    await exited;
  }
  // Killed without releasing: the lock is stale now.
  assert.equal(liveLockHolder(paths), null);
  assert.ok(acquireLock(paths));
});

test('a lock in a format this platform cannot compare falls back to the pid being alive', () => {
  const paths = homePaths(tmpHome());
  writeFileSync(paths.lockFile, `${process.pid}\nThu Jan  1 00:00:00 1970\n`);
  assert.equal(liveLockHolder(paths), process.pid);
  assert.equal(acquireLock(paths), null);
});

// /proc/<pid>/stat: "pid (comm) state ppid ...", starttime is field 22. comm is the raw command
// name and may hold spaces and parentheses, so fields are counted after the last ')'.
function procStat(pid, comm, starttime) {
  const after = ['S', ...Array.from({ length: 18 }, (_, i) => String(i + 4)), String(starttime), '23', '24'];
  return `${pid} (${comm}) ${after.join(' ')}\n`;
}

test('reads the start time from /proc/<pid>/stat whatever the command name holds', () => {
  assert.equal(parseProcStatStartTime(procStat(42, 'node', 987654)), '987654');
  assert.equal(parseProcStatStartTime(procStat(42, 'a) (b c) 1 2', 987654)), '987654');
  assert.equal(parseProcStatStartTime(procStat(42, ')', 5)), '5');
  assert.equal(parseProcStatStartTime('42 (node) S 1 2'), null);
  assert.equal(parseProcStatStartTime('garbage'), null);
});

test('on Linux a process is known by boot id and start ticks, which a clock step does not move', () => {
  const files = {
    '/proc/sys/kernel/random/boot_id': 'b0b0-1\n',
    '/proc/42/stat': procStat(42, 'node (launcher)', 987654),
  };
  const readFile = (file) => {
    if (!(file in files)) throw Object.assign(new Error(`ENOENT ${file}`), { code: 'ENOENT' });
    return files[file];
  };
  const ps = () => assert.fail('ps must not be used on Linux');
  const linux = { platform: 'linux', readFile, ps };
  assert.equal(processIdentity(42, linux), 'linux:b0b0-1:987654');
  assert.equal(processIdentity(43, linux), null);
  files['/proc/sys/kernel/random/boot_id'] = 'b0b0-2\n';
  assert.equal(processIdentity(42, linux), 'linux:b0b0-2:987654');
  // Elsewhere it is the start time ps prints.
  assert.equal(processIdentity(42, { platform: 'darwin', ps: () => 'Sat Nov 14 16:51:26 2026' }), 'ps:Sat Nov 14 16:51:26 2026');
  assert.equal(processIdentity(42, { platform: 'darwin', ps: () => null }), null);
});

test('the identity of a running process is the same every time', () => {
  const first = processIdentity(process.pid);
  assert.ok(first);
  for (let i = 0; i < 5; i++) assert.equal(processIdentity(process.pid), first);
});

test('CANONSPEC_HOME overrides the home dir', () => {
  assert.equal(canonspecHome({ CANONSPEC_HOME: '/x/y' }), '/x/y');
  assert.equal(canonspecHome({}), join(homedir(), '.canonspec'));
  const p = homePaths('/h');
  assert.equal(p.pgData, join('/h', 'pgdata'));
  assert.equal(p.rendererStatusFile, join('/h', 'renderer-status'));
});

test('packageVersion reads package.json', () => {
  assert.equal(packageVersion(), '0.2.0');
});

test('compareVersions orders versions by semver precedence', () => {
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
  assert.equal(compareVersions('0.10.0', '0.9.0'), 1);
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1);
  assert.equal(compareVersions('0.1.1', '0.1.0'), 1);
  // A pre-release comes before its release; identifiers compare numerically, then as text.
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0'), -1);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0-beta.10'), -1);
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareVersions('1.0.0-alpha.beta', '1.0.0-alpha.1'), 1);
  assert.equal(compareVersions('1.0.0+build.5', '1.0.0+build.6'), 0);
  assert.equal(compareVersions('not a version', '1.0.0'), null);
  assert.equal(compareVersions('1.0.0', undefined), null);
});

test('ensurePrivateDirs creates the data home and its private dirs 0700, and tightens existing ones', () => {
  const paths = homePaths(join(tmpHome(), 'nested', 'home'));
  ensurePrivateDirs(paths);
  for (const dir of [paths.home, paths.logs, paths.uploads, paths.browsers]) {
    assertMode(dir, 0o700, dir);
  }
  // An install from before: npm and mkdir left them 0755.
  for (const dir of [paths.home, paths.logs, paths.uploads, paths.browsers]) chmodSync(dir, 0o755);
  mkdirSync(paths.runtime);
  chmodSync(paths.runtime, 0o755);
  ensurePrivateDirs(paths);
  for (const dir of [paths.home, paths.logs, paths.uploads, paths.browsers]) {
    assertMode(dir, 0o700, dir);
  }
  // The installed code is not private.
  assertMode(paths.runtime, 0o755);
});

test('a fresh data home is created 0700 by whoever writes to it first', () => {
  const paths = homePaths(join(tmpHome(), 'home'));
  writeState(paths, { a: 1 });
  assertMode(paths.home, 0o700);
  const other = homePaths(join(tmpHome(), 'home'));
  acquireLock(other).release();
  assertMode(other.home, 0o700);
});

test('processIdentity on Windows is the start time PowerShell reports', () => {
  const win = (winStart) => ({ platform: 'win32', winStart, ps: () => assert.fail('ps must not be used on Windows') });
  assert.equal(processIdentity(42, win(() => '2026-11-16T01:02:03.0000000Z')), 'win:2026-11-16T01:02:03.0000000Z');
  assert.equal(processIdentity(42, win(() => null)), null);
});

test('a Windows lock whose pid now has another start time is stale', () => {
  const paths = homePaths(tmpHome());
  // This test process stands in for the pid that was reused.
  writeFileSync(paths.lockFile, `${process.pid}\nwin:2026-11-16T01:02:03.0000000Z\n`);
  const reused = () => 'win:2026-11-16T09:09:09.0000000Z';
  assert.equal(liveLockHolder(paths, reused), null);
  const same = () => 'win:2026-11-16T01:02:03.0000000Z';
  assert.equal(liveLockHolder(paths, same), process.pid);
});

// I6: a Windows lock last written before this boot is stale without asking PowerShell, unless
// an identity that can be read says otherwise (a clock stepped forward).
test('a Windows lock written before the last boot is stale when no identity can tell', () => {
  const paths = homePaths(tmpHome());
  writeFileSync(paths.lockFile, `${process.pid}\nwin:2026-11-16T01:02:03.0000000Z\n`);
  const now = Date.now();
  const hourAgo = (now - 3600_000) / 1000;
  utimesSync(paths.lockFile, hourAgo, hourAgo);
  const unreadable = () => null;
  const same = () => 'win:2026-11-16T01:02:03.0000000Z';
  const other = () => 'win:2026-11-16T09:09:09.0000000Z';
  const win = (uptimeSeconds) => ({ platform: 'win32', uptime: () => uptimeSeconds, now: () => now });
  // Booted 10 minutes ago, lock an hour old, identity unreadable (the bridge's check): stale.
  assert.equal(liveLockHolder(paths, unreadable, win(600)), null);
  // Same, but the identity matches: the clock was stepped forward; the launcher still holds it.
  assert.equal(liveLockHolder(paths, same, win(600)), process.pid);
  // Same, identity differs: stale.
  assert.equal(liveLockHolder(paths, other, win(600)), null);
  // Booted two hours ago: the lock is from this boot, so the identity decides.
  assert.equal(liveLockHolder(paths, same, win(7200)), process.pid);
  assert.equal(liveLockHolder(paths, unreadable, win(7200)), process.pid);
  // Within the minute's margin around the boot time: not judged by the boot time.
  assert.equal(liveLockHolder(paths, unreadable, win(3600 - 30)), process.pid);
  // Other platforms never use the boot time.
  assert.equal(liveLockHolder(paths, () => null, { platform: 'darwin', uptime: () => 600, now: () => now }), process.pid);
});
