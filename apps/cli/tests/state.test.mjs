import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homePaths, screenSpecHome } from '../lib/paths.mjs';
import { readState, writeState, acquireLock, liveLockHolder, packageVersion } from '../lib/state.mjs';

const tmpHome = () => mkdtempSync(join(tmpdir(), 'ss-home-'));

test('state file is written 0600 and merged', () => {
  const paths = homePaths(tmpHome());
  assert.equal(readState(paths), null);
  writeState(paths, { version: '0.1.0', port: 3911, key: 'k' });
  writeState(paths, { pid: 42 });
  assert.deepEqual(readState(paths), { version: '0.1.0', port: 3911, key: 'k', pid: 42 });
  assert.equal(statSync(paths.stateFile).mode & 0o777, 0o600);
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

// Several processes call acquireLock at the same instant, against no lock and against a stale one.
// Exactly one may win each round; each winner holds on until every contender has tried.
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
      setTimeout(() => {}, 400);
    `;
    const results = await Promise.all(
      Array.from({ length: 8 }, () => new Promise((resolve) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', script]);
        let out = '';
        child.stdout.on('data', (c) => (out += c));
        child.stderr.on('data', (c) => (out += c));
        child.once('exit', () => resolve(out));
      })),
    );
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
  const unrelated = spawn('sleep', ['30'], { stdio: 'ignore' });
  try {
    writeFileSync(paths.lockFile, `${unrelated.pid}\nThu Jan  1 00:00:00 1970\n`);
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

test('SCREEN_SPEC_HOME overrides the home dir', () => {
  assert.equal(screenSpecHome({ SCREEN_SPEC_HOME: '/x/y' }), '/x/y');
  assert.equal(screenSpecHome({}), join(homedir(), '.screen-spec'));
  const p = homePaths('/h');
  assert.equal(p.pgData, '/h/pgdata');
  assert.equal(p.rendererStatusFile, '/h/renderer-status');
});

test('packageVersion reads package.json', () => {
  assert.equal(packageVersion(), '0.1.0');
});
