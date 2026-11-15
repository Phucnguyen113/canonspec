import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homePaths } from '../lib/paths.mjs';
import { spawnLogged, waitForPort } from '../lib/child.mjs';

const tmpPaths = () => homePaths(mkdtempSync(join(tmpdir(), 'ss-child-')));
const env = () => ({ PATH: process.env.PATH, HOME: process.env.HOME });

test('spawnLogged appends the child output to the named log file', async () => {
  const paths = tmpPaths();
  const proc = spawnLogged(paths, 'echoer', process.execPath, ['-e', 'console.log("out"); console.error("err")'], env(), {
    logFile: 'echo.log',
  });
  assert.equal(proc.name, 'echoer');
  assert.equal(await proc.exited, 0);
  assert.equal(proc.running(), false);
  assert.equal(readFileSync(join(paths.logs, 'echo.log'), 'utf8').split('\n').filter(Boolean).sort().join(','), 'err,out');
});

test('waitForPort resolves once the child listens, and stop() ends it', async () => {
  const paths = tmpPaths();
  const port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const proc = spawnLogged(
    paths,
    'listener',
    process.execPath,
    ['-e', `require('net').createServer().listen(${port}, '127.0.0.1')`],
    env(),
  );
  await waitForPort(proc, port);
  assert.equal(proc.running(), true);
  await proc.stop();
  assert.equal(proc.running(), false);
});

test('waitForPort rejects when the child exits first', async () => {
  const paths = tmpPaths();
  const proc = spawnLogged(paths, 'quitter', process.execPath, ['-e', 'process.exit(3)'], env());
  await assert.rejects(waitForPort(proc, 1), /quitter exited before listening \(3\); see logs\/server\.log/);
});

test('a command that cannot be spawned is not running, is logged, and waitForPort fails fast', async () => {
  const paths = tmpPaths();
  const proc = spawnLogged(paths, 'ghost', 'screen-spec-no-such-binary', [], env(), { logFile: 'ghost.log' });
  await proc.exited;
  assert.equal(proc.running(), false);
  const started = Date.now();
  await assert.rejects(waitForPort(proc, 1), /ghost exited before listening/);
  assert.ok(Date.now() - started < 5000);
  assert.match(readFileSync(join(paths.logs, 'ghost.log'), 'utf8'), /ENOENT/);
});
