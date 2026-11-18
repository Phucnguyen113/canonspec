import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import * as nodeModule from 'node:module';
import { fileURLToPath } from 'node:url';
import { homePaths } from '../lib/paths.mjs';
import { readState, writeState } from '../lib/state.mjs';
import { serverStatus, stopServer } from '../lib/server-control.mjs';
import { ensureServer, runBridge, stillServing } from '../lib/bridge.mjs';

// The import probe (fixtures/import-probe.mjs) needs module.registerHooks, Node 22.15 and newer.
const noRegisterHooks = typeof nodeModule.registerHooks === 'function' ? false : `module.registerHooks needs Node 22.15+ (this is ${process.version})`;
const here = dirname(fileURLToPath(import.meta.url));
const fakeLauncher = join(here, 'fixtures', 'fake-launcher.mjs');
const VERSION = '1.0.0-bridge-test';
const OLDER = '0.9.0';
const NEWER = '1.1.0';
const DEAD_PID = 999999;

const tmpPaths = () => homePaths(mkdtempSync(join(tmpdir(), 'ss-bridge-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- Fake launchers ----------------------------------------------------------------------------

const children = [];

function startFake(paths, version = VERSION, env = {}) {
  const child = spawn(process.execPath, [fakeLauncher], {
    env: { PATH: process.env.PATH, CANONSPEC_HOME: paths.home, FAKE_VERSION: version, ...env },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  child.exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal)));
  children.push(child);
  return child;
}

// A spawnLauncher for runBridge that records each call and starts a fake launcher.
function fakeSpawner(version = VERSION) {
  const calls = [];
  const spawnLauncher = (paths) => {
    calls.push(paths.home);
    return startFake(paths, version);
  };
  return { spawnLauncher, calls };
}

const refuseSpawn = () => assert.fail('spawnLauncher must not be called');

async function waitRunning(paths, version = VERSION) {
  for (let i = 0; i < 200; i++) {
    const status = await serverStatus(paths);
    if (status.running && status.version === version) return status;
    await sleep(50);
  }
  throw new Error('fake launcher did not come up');
}

function launches(paths) {
  const file = join(paths.home, 'launches');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
}

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await child.exited;
  }
});

// ---- Bridge harness ----------------------------------------------------------------------------

// Runs a bridge over in-memory stdio. Returns the raw stdout text, its parsed lines and stderr.
function startBridge(paths, options = {}) {
  const input = new PassThrough();
  const output = new PassThrough();
  const stderr = new PassThrough();
  let out = '';
  let err = '';
  output.on('data', (c) => (out += c));
  stderr.on('data', (c) => (err += c));
  const done = runBridge({ paths, version: VERSION, input, output, stderr, ...options });
  return {
    send: (...messages) => {
      for (const m of messages) input.write(`${typeof m === 'string' ? m : JSON.stringify(m)}\n`);
    },
    end: () => input.end(),
    done,
    raw: () => out,
    lines: () => out.split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    stderr: () => err,
  };
}

async function runToEnd(paths, messages, options) {
  const bridge = startBridge(paths, options);
  bridge.send(...messages);
  bridge.end();
  await bridge.done;
  return bridge;
}

const request = (id, method) => ({ jsonrpc: '2.0', id, method, params: {} });
const notification = (method) => ({ jsonrpc: '2.0', method });

async function waitForLines(bridge, count) {
  for (let i = 0; i < 400 && bridge.lines().length < count; i++) await sleep(25);
  return bridge.lines();
}

// ---- Tests -------------------------------------------------------------------------------------

test('relays JSON and SSE responses line by line, nothing else on stdout', async () => {
  const paths = tmpPaths();
  const server = startFake(paths);
  await waitRunning(paths);
  const { key } = readState(paths);

  // Pipelined in one write: the slow answer must still come out before the later ones.
  const bridge = await runToEnd(
    paths,
    [
      request(1, 'initialize'),
      notification('notifications/initialized'),
      request(2, 'slow'),
      '',
      request(3, 'stream'),
      request('four', 'tools/list'),
      'this is not json',
    ],
    { spawnLauncher: refuseSpawn },
  );

  assert.ok(bridge.raw().endsWith('\n'));
  const lines = bridge.lines();
  assert.deepEqual(
    lines.map((m) => m.id ?? m.method ?? null),
    [1, 2, 'notifications/progress', 3, 'four', null],
  );
  assert.ok(lines.every((m) => m.jsonrpc === '2.0'));
  const [init, slow, , stream, list, parseError] = lines;
  assert.equal(init.result.session, null);
  assert.equal(init.result.accept, 'application/json, text/event-stream');
  assert.equal(init.result.contentType, 'application/json');
  // The session id from initialize rides on every later request.
  for (const m of [slow, stream, list]) assert.equal(m.result.session, `session-${server.pid}`);
  assert.equal(stream.result.method, 'stream');
  assert.equal(parseError.error.code, -32700);
  assert.equal(launches(paths).length, 1);
  assert.equal(key, readState(paths).key);
});

test('starts the server when health fails, then relays', async () => {
  const paths = tmpPaths();
  // A stale server.json: its port answers health with our version, but its launcher is gone.
  const impostor = http.createServer((req, res) => res.end(JSON.stringify({ version: VERSION })));
  await new Promise((r) => impostor.listen(0, '127.0.0.1', r));
  writeState(paths, { pid: DEAD_PID, port: impostor.address().port, version: VERSION, key: 'xfs_kept' });
  writeFileSync(paths.lockFile, String(DEAD_PID));

  const { spawnLauncher, calls } = fakeSpawner();
  try {
    const bridge = await runToEnd(paths, [request(1, 'initialize'), request(2, 'tools/list')], { spawnLauncher });
    assert.deepEqual(calls, [paths.home]);
    const [first, second] = bridge.lines();
    assert.equal(first.result.version, VERSION);
    assert.equal(second.result.pid, Number(launches(paths)[0]));
    assert.equal(readState(paths).key, 'xfs_kept');
  } finally {
    impostor.close();
  }
});

// Windows has no SIGTERM: stopServer asks the launcher over HTTP. The bridge's restart of an older
// server (next test) waits on that, so a launcher that ignored it would hang the suite there.
test('stopServer the Windows way stops a running launcher', async () => {
  const paths = tmpPaths();
  const server = startFake(paths);
  await waitRunning(paths);
  assert.equal(await stopServer(paths, { platform: 'win32' }), true);
  assert.equal(await server.exited, 0);
  assert.deepEqual(await serverStatus(paths), { running: false });
});

test('restarts a server running an older version', async () => {
  const paths = tmpPaths();
  const old = startFake(paths, OLDER);
  await waitRunning(paths, OLDER);

  const { spawnLauncher, calls } = fakeSpawner();
  const bridge = await runToEnd(paths, [request(1, 'initialize')], { spawnLauncher });
  assert.equal(await old.exited, 0);
  assert.equal(calls.length, 1);
  const [answer] = bridge.lines();
  assert.equal(answer.result.version, VERSION);
  assert.notEqual(answer.result.pid, old.pid);
});

// After `npm install canonspec@latest`, a harness session still runs the bridge it started
// with, while the launcher it spawns (bin/canonspec.mjs) is the new code.
test('an older bridge uses a newer server and does not stop it', async () => {
  const paths = tmpPaths();
  const newer = startFake(paths, NEWER);
  await waitRunning(paths, NEWER);

  const bridge = await runToEnd(paths, [request(1, 'initialize'), request(2, 'tools/list')], { spawnLauncher: refuseSpawn });
  const [first, second] = bridge.lines();
  assert.equal(first.result.version, NEWER);
  assert.equal(second.result.pid, newer.pid);
  assert.equal(newer.exitCode, null, 'the newer server was stopped');
  assert.equal((await serverStatus(paths)).version, NEWER);
  assert.match(bridge.stderr(), /1\.1\.0.*newer than this bridge \(1\.0\.0-bridge-test\)/);
});

test('an older bridge that starts the server keeps the newer version it gets', async () => {
  const paths = tmpPaths();
  const { spawnLauncher, calls } = fakeSpawner(NEWER);
  const bridge = await runToEnd(paths, [request(1, 'initialize'), request(2, 'tools/list'), request(3, 'tools/list')], {
    spawnLauncher,
  });
  const lines = bridge.lines();
  assert.deepEqual(lines.map((m) => m.result?.version), [NEWER, NEWER, NEWER], JSON.stringify(lines));
  assert.equal(calls.length, 1);
  assert.equal(launches(paths).length, 1);
  assert.equal((await serverStatus(paths)).running, true);
});

test('two bridges starting together share one launcher', async () => {
  const paths = tmpPaths();
  // Left by a launcher killed with SIGKILL: both fake launchers race to take it over.
  writeFileSync(paths.lockFile, String(DEAD_PID));
  const { spawnLauncher, calls } = fakeSpawner();

  const [a, b] = await Promise.all([
    runToEnd(paths, [request(1, 'initialize')], { spawnLauncher }),
    runToEnd(paths, [request(1, 'initialize')], { spawnLauncher }),
  ]);
  // Neither saw a live launcher, so both spawned one; the lock lets exactly one of them run.
  assert.equal(calls.length, 2);
  assert.equal(launches(paths).length, 1, `launchers that took the lock: ${launches(paths)}`);
  assert.equal(a.lines()[0].result.pid, b.lines()[0].result.pid);
  assert.equal(a.lines()[0].result.pid, Number(launches(paths)[0]));
});

test('answers a JSON-RPC error when the server never comes up', async () => {
  const paths = tmpPaths();
  let calls = 0;
  const bridge = await runToEnd(
    paths,
    [request(1, 'initialize'), notification('notifications/initialized'), request(2, 'tools/list')],
    { spawnLauncher: () => { calls++; }, timeoutMs: 1000 },
  );
  const lines = bridge.lines();
  assert.deepEqual(lines.map((m) => m.id), [1, 2]);
  for (const m of lines) {
    assert.equal(m.error.code, -32000);
    assert.match(m.error.message, /^Canonspec could not start: .+\. Run "canonspec logs"\.$/);
  }
  // Both requests were waiting on the same start, so they share its failure: one spawn.
  assert.equal(calls, 1);
  assert.match(bridge.stderr(), /could not start/);
});

test('a launcher that exits with an error fails the request without waiting out the timeout', async () => {
  const paths = tmpPaths();
  const started = Date.now();
  const bridge = await runToEnd(paths, [request(7, 'initialize')], {
    spawnLauncher: () => spawn(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' }),
  });
  assert.ok(Date.now() - started < 10_000);
  const [answer] = bridge.lines();
  assert.equal(answer.id, 7);
  assert.match(answer.error.message, /could not start: .*exited with code 3/);
});

test('starts the server again when it stopped between messages', async () => {
  const paths = tmpPaths();
  const { spawnLauncher, calls } = fakeSpawner();
  const bridge = startBridge(paths, { spawnLauncher });
  bridge.send(request(1, 'initialize'));
  const [first] = await waitForLines(bridge, 1);

  // The idle shutdown: the launcher stops and clears its port.
  const firstServer = children.find((c) => c.pid === first.result.pid);
  firstServer.kill('SIGTERM');
  await firstServer.exited;

  bridge.send(request(2, 'tools/list'));
  bridge.end();
  await bridge.done;
  const [, second] = bridge.lines();
  assert.equal(second.id, 2);
  assert.equal(second.result.version, VERSION);
  assert.notEqual(second.result.pid, first.result.pid);
  assert.equal(calls.length, 2);
});

test('never sends the key to whatever took the port after the server stopped', async () => {
  const paths = tmpPaths();
  const { spawnLauncher, calls } = fakeSpawner();
  const bridge = startBridge(paths, { spawnLauncher });
  bridge.send(request(1, 'initialize'));
  const [first] = await waitForLines(bridge, 1);
  const { port } = readState(paths);

  // The idle shutdown frees the port, and another app binds it.
  const firstServer = children.find((c) => c.pid === first.result.pid);
  firstServer.kill('SIGTERM');
  await firstServer.exited;
  const seen = [];
  const foreign = http.createServer((req, res) => {
    seen.push(req.headers.authorization ?? '(none)');
    res.writeHead(404).end();
  });
  await new Promise((r) => foreign.listen(port, '127.0.0.1', r));
  try {
    bridge.send(request(2, 'tools/list'));
    bridge.end();
    await bridge.done;
  } finally {
    foreign.close();
  }
  assert.deepEqual(seen, []);
  const [, second] = bridge.lines();
  assert.equal(second.id, 2);
  assert.equal(second.result.version, VERSION);
  assert.notEqual(second.result.pid, first.result.pid);
  assert.equal(calls.length, 2);
});

test('a request the server stopped while answering is not sent twice; the next one starts it again', async () => {
  const paths = tmpPaths();
  const { spawnLauncher, calls } = fakeSpawner();
  const bridge = await runToEnd(paths, [request(1, 'initialize'), request(2, 'crash'), request(3, 'tools/list')], {
    spawnLauncher,
  });
  const [first, crashed, third] = bridge.lines();
  assert.equal(first.id, 1);
  assert.equal(crashed.id, 2);
  assert.equal(crashed.error.code, -32000);
  assert.match(crashed.error.message, /500/);
  assert.equal(third.id, 3);
  assert.notEqual(third.result.pid, first.result.pid);
  // A resent `crash` would have stopped the second server too.
  assert.equal(calls.length, 2);
  assert.equal(launches(paths).length, 2);
});

test('ensureServer returns the port and key of a running server of the same version', async () => {
  const paths = tmpPaths();
  startFake(paths);
  const status = await waitRunning(paths);
  assert.deepEqual(await ensureServer(paths, { version: VERSION, spawnLauncher: refuseSpawn }), {
    port: status.port,
    key: readState(paths).key,
    pid: readState(paths).pid,
  });
});

// `canonspec mcp` runs this module for as long as the harness session lasts: it must not load
// the database stack, whose exit-hook would take over the bridge's SIGINT/SIGTERM.
test('importing the bridge loads neither embedded-postgres nor pg and installs no handlers', { skip: noRegisterHooks }, () => {
  const probe = join(here, 'fixtures', 'import-probe.mjs');
  const report = JSON.parse(execFileSync(process.execPath, [probe, join(here, '..', 'lib', 'bridge.mjs')], { encoding: 'utf8' }));
  assert.deepEqual(report, { heavy: [], listeners: { SIGINT: 0, SIGTERM: 0, beforeExit: 0, exit: 0 } });
});

// I6: the bridge checks this before every message; on Windows an identity is a PowerShell spawn.
test('stillServing on Windows trusts the live pid and never looks up its identity', () => {
  const paths = tmpPaths();
  writeState(paths, { port: 4321, pid: process.pid });
  writeFileSync(paths.lockFile, `${process.pid}\nwin:2026-11-16T01:02:03.0000000Z\n`);
  const server = { port: 4321, pid: process.pid };
  const noIdentity = () => assert.fail('no identity lookup expected on Windows');
  assert.equal(stillServing(paths, server, { platform: 'win32', identity: noIdentity }), true);
  assert.equal(stillServing(paths, { ...server, port: 4322 }, { platform: 'win32', identity: noIdentity }), false);
  writeState(paths, { pid: DEAD_PID });
  writeFileSync(paths.lockFile, `${DEAD_PID}\n`);
  assert.equal(stillServing(paths, { port: 4321, pid: DEAD_PID }, { platform: 'win32', identity: noIdentity }), false);
});

test('stillServing elsewhere still compares the identity', () => {
  const paths = tmpPaths();
  writeState(paths, { port: 4321, pid: process.pid });
  writeFileSync(paths.lockFile, `${process.pid}\nps:Mon Nov 16 01:02:03 2026\n`);
  const server = { port: 4321, pid: process.pid };
  assert.equal(stillServing(paths, server, { platform: 'darwin', identity: () => 'ps:Mon Nov 16 01:02:03 2026' }), true);
  assert.equal(stillServing(paths, server, { platform: 'darwin', identity: () => 'ps:Tue Nov 17 09:09:09 2026' }), false);
});
