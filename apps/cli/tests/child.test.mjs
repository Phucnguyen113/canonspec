import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homePaths } from '../lib/paths.mjs';
import { spawn } from 'node:child_process';
import { spawnLogged, stopProcess, waitForPort } from '../lib/child.mjs';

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
  const proc = spawnLogged(paths, 'ghost', 'canonspec-no-such-binary', [], env(), { logFile: 'ghost.log' });
  await proc.exited;
  assert.equal(proc.running(), false);
  const started = Date.now();
  await assert.rejects(waitForPort(proc, 1), /ghost exited before listening/);
  assert.ok(Date.now() - started < 5000);
  assert.match(readFileSync(join(paths.logs, 'ghost.log'), 'utf8'), /ENOENT/);
});

const exitPromise = (child) => new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal)));

test('windows stop disconnects an IPC child and it exits on its own', async () => {
  const child = spawn(process.execPath, ['-e', "process.on('disconnect',()=>process.exit(0));setInterval(()=>{},1000)"], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = exitPromise(child);
  const killed = [];
  await stopProcess(child, exited, { graceMs: 5000, platform: 'win32', killTree: (pid) => killed.push(pid) });
  assert.equal(await exited, 0);
  assert.deepEqual(killed, []);
});

test('windows stop kills the tree when the child ignores disconnect', async () => {
  const child = spawn(process.execPath, ['-e', "process.channel.ref();process.on('disconnect',()=>{});setInterval(()=>{},1000)"], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = exitPromise(child);
  const killed = [];
  await stopProcess(child, exited, {
    graceMs: 200,
    platform: 'win32',
    killTree: (pid) => { killed.push(pid); child.kill(); },
  });
  await exited;
  assert.deepEqual(killed, [child.pid]);
});

test('windows stop falls through to kill() when disconnect throws, and still arms the grace timer', async () => {
  let resolveExit;
  const exited = new Promise((r) => (resolveExit = r));
  const calls = [];
  const child = {
    pid: 4242,
    connected: true,
    disconnect: () => { calls.push('disconnect'); throw new Error('ERR_IPC_DISCONNECTED'); },
    kill: () => calls.push('kill'),
  };
  const killed = [];
  await stopProcess(child, exited, {
    graceMs: 50,
    platform: 'win32',
    killTree: (pid) => { killed.push(pid); resolveExit(0); },
  });
  assert.deepEqual(calls, ['disconnect', 'kill']);
  assert.deepEqual(killed, [4242]);
});
