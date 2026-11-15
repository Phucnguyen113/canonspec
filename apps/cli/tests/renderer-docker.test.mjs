import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homePaths } from '../lib/paths.mjs';
import {
  CONTAINER_NAME,
  RENDERER_IMAGE_REPO,
  dockerRunArgs,
  dockerUsable,
  markRendererDisabled,
  rendererImage,
  runAsync,
  startDockerRenderer,
} from '../lib/renderer-docker.mjs';

const tmpPaths = () => homePaths(mkdtempSync(join(tmpdir(), 'ss-rdock-')));
const status = (p) => readFileSync(p.rendererStatusFile, 'utf8').trim().split(/\s/)[0];
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });

test('image name follows the CLI version unless team.json overrides it', () => {
  assert.equal(RENDERER_IMAGE_REPO, 'ghcr.io/phucnguyen113/screen-spec-renderer');
  assert.equal(CONTAINER_NAME, 'screen-spec-renderer');
  assert.equal(rendererImage('1.2.3', {}), `${RENDERER_IMAGE_REPO}:1.2.3`);
  assert.equal(rendererImage('1.2.3', { rendererImage: 'x/y:z' }), 'x/y:z');
});

test('dockerRunArgs mirrors the compose renderer isolation', () => {
  assert.deepEqual(dockerRunArgs({ image: 'img:1', port: 3100 }), [
    'run', '--rm', '--init', '--name', 'screen-spec-renderer', '-p', '127.0.0.1:3100:3100',
    '--shm-size', '1g', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true', '--read-only',
    '--tmpfs', '/tmp', '-e', 'HOME=/tmp', 'img:1',
  ]);
});

test('dockerUsable explains each failure', async () => {
  const run = (r) => async () => r;
  const noSleep = async () => {};
  assert.deepEqual(await dockerUsable({ run: run({ status: 0, stdout: '27.0\n' }), sleep: noSleep }), { ok: true });
  assert.match((await dockerUsable({ run: run({ error: Object.assign(new Error('x'), { code: 'ENOENT' }) }), sleep: noSleep })).reason, /^Docker is not installed$/);
  assert.match(
    (await dockerUsable({ run: run({ status: 1, stderr: 'permission denied while trying to connect' }), sleep: noSleep })).reason,
    /this user cannot use Docker \(add it to the docker group, then restart the service\)/,
  );
  assert.equal((await dockerUsable({ run: run({ status: 1, stderr: 'Cannot connect to the Docker daemon' }), sleep: noSleep })).reason, 'Docker is not running');
  let seen;
  await dockerUsable({ run: async (cmd, args, opts) => { seen = [cmd, args, opts]; return { status: 0 }; } });
  assert.deepEqual(seen[1], ['info', '--format', '{{.ServerVersion}}']);
  assert.equal(seen[2].timeout, 10_000);
  assert.deepEqual(seen[2].stdio, ['ignore', 'pipe', 'pipe'], 'stderr is read for "permission denied"');
});

// A run that answers from a list, one result per call, recording each call; sleeps are recorded.
function scripted(results) {
  const calls = [];
  const sleeps = [];
  return {
    calls,
    sleeps,
    run: async (...args) => { calls.push(args); return results[Math.min(calls.length - 1, results.length - 1)]; },
    sleep: async (ms) => { sleeps.push(ms); },
  };
}
const NOT_RUNNING = { status: 1, stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock' };

test('dockerUsable waits for a Docker that is still starting (after a reboot): 6 tries, 5 s apart', async () => {
  const late = scripted([NOT_RUNNING, NOT_RUNNING, { status: 0, stdout: '27.0\n' }]);
  assert.deepEqual(await dockerUsable({ run: late.run, sleep: late.sleep }), { ok: true });
  assert.equal(late.calls.length, 3);
  assert.deepEqual(late.sleeps, [5000, 5000]);

  const never = scripted([NOT_RUNNING]);
  assert.deepEqual(await dockerUsable({ run: never.run, sleep: never.sleep }), { ok: false, reason: 'Docker is not running' });
  assert.equal(never.calls.length, 6);
  assert.deepEqual(never.sleeps, [5000, 5000, 5000, 5000, 5000]);
});

test('dockerUsable does not retry a missing Docker or a user without access', async () => {
  for (const result of [
    { status: null, error: Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }) },
    { status: 1, stderr: 'permission denied while trying to connect to the Docker daemon socket' },
  ]) {
    const s = scripted([result]);
    assert.equal((await dockerUsable({ run: s.run, sleep: s.sleep })).ok, false);
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.sleeps, []);
  }
});

test('dockerUsable stops retrying once the launcher is stopping', async () => {
  let stop = false;
  const s = scripted([NOT_RUNNING]);
  const sleep = async (ms) => { s.sleeps.push(ms); stop = true; };
  assert.equal((await dockerUsable({ run: s.run, sleep, stopping: () => stop })).reason, 'Docker is not running');
  assert.equal(s.calls.length, 1);
});

test('dockerUsable never blocks the event loop: it is async even when docker hangs', async () => {
  let ticked = false;
  setImmediate(() => { ticked = true; });
  const hung = dockerUsable({ run: () => new Promise((r) => setTimeout(() => r({ status: 0 }), 50)), sleep: async () => {} });
  assert.ok(hung instanceof Promise);
  assert.deepEqual(await hung, { ok: true });
  assert.equal(ticked, true);
});

// `present`: whether `docker image inspect` finds the image on this machine.
function fakes(port, { pullStatus = 0, present = false } = {}) {
  const calls = [];
  const spawned = {};
  const run = (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    if (args[0] === 'image') return { status: present ? 0 : 1 };
    return { status: args[0] === 'pull' ? pullStatus : 0 };
  };
  let server;
  const spawnProc = (_paths, name, cmd, args, env, opts) => {
    calls.push([cmd, ...args]);
    spawned.opts = { env, opts };
    server = http.createServer((_q, res) => res.end('ok')).listen(port, '127.0.0.1');
    spawned.server = server;

    let resolveExit;
    const exited = new Promise((r) => (resolveExit = r));
    spawned.die = (c) => { server.close(); resolveExit(c); };
    return {
      name, logFile: opts.logFile, exited, running: () => true,
      async stop() { server.close(); resolveExit(0); },
    };
  };
  return { calls, spawned, run, spawnProc };
}

test('startDockerRenderer pulls a missing image, clears, runs, waits, and goes downloading then ready', async () => {
  const paths = tmpPaths();
  const port = await freePort();
  const f = fakes(port);
  const seen = [];
  const run = (cmd, args, opts) => {
    seen.push(status(paths));
    return f.run(cmd, args, opts);
  };
  const r = await startDockerRenderer(paths, { image: 'img:1', port, run, spawnProc: f.spawnProc });
  assert.deepEqual(seen, ['downloading', 'downloading', 'downloading']);
  assert.deepEqual(f.calls, [
    ['docker', 'image', 'inspect', 'img:1'],
    ['docker', 'pull', 'img:1'],
    ['docker', 'rm', '-f', 'screen-spec-renderer'],
    ['docker', ...dockerRunArgs({ image: 'img:1', port })],
  ]);
  assert.equal(status(paths), 'ready');
  assert.equal(f.spawned.opts.opts.logFile, 'renderer.log');
  assert.deepEqual(Object.keys(f.spawned.opts.env).sort(), ['HOME', 'PATH']);
  await r.stop();
  assert.deepEqual(f.calls.at(-1), ['docker', 'stop', '-t', '10', 'screen-spec-renderer']);
});

test('a failed pull writes failed, logs why and throws', async () => {
  const paths = tmpPaths();
  const f = fakes(await freePort(), { pullStatus: 1 });
  await assert.rejects(startDockerRenderer(paths, { image: 'img:1', port: 1, run: f.run, spawnProc: f.spawnProc }), /pull/);
  assert.equal(status(paths), 'failed');
  assert.match(readFileSync(join(paths.logs, 'renderer.log'), 'utf8'), /docker pull img:1 failed/);
  assert.equal(f.calls.length, 2);
});

// The tag is the CLI version, so an image already here is the right one: a restart works offline
// or while the registry is down, and an image built or loaded on the server (rendererImage) runs
// without a registry at all.
test('an image already on this machine is not pulled again', async () => {
  const paths = tmpPaths();
  const port = await freePort();
  const f = fakes(port, { present: true, pullStatus: 1 });
  const r = await startDockerRenderer(paths, { image: 'local/renderer:smoke', port, run: f.run, spawnProc: f.spawnProc });
  assert.deepEqual(f.calls, [
    ['docker', 'image', 'inspect', 'local/renderer:smoke'],
    ['docker', 'rm', '-f', 'screen-spec-renderer'],
    ['docker', ...dockerRunArgs({ image: 'local/renderer:smoke', port })],
  ]);
  assert.equal(status(paths), 'ready');
  assert.match(readFileSync(join(paths.logs, 'renderer.log'), 'utf8'), /using the local image local\/renderer:smoke \(not pulled\)/);
  await r.stop();
});

// A Docker daemon that hangs must not hold the renderer at "downloading" forever: the presence
// check has a timeout, and a timed-out check goes on to the pull like any other failure.
test('the presence check has a timeout; a timed-out check falls through to the pull', async () => {
  const paths = tmpPaths();
  const port = await freePort();
  const f = fakes(port);
  let inspectOpts;
  const run = (cmd, args, opts) => {
    if (args[0] === 'image') {
      inspectOpts = opts;
      f.calls.push([cmd, ...args]);
      return { status: null, signal: 'SIGTERM', error: Object.assign(new Error('spawnSync docker ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
    }
    return f.run(cmd, args, opts);
  };
  const r = await startDockerRenderer(paths, { image: 'img:1', port, run, spawnProc: f.spawnProc });
  assert.equal(inspectOpts.timeout, 30_000);
  assert.deepEqual(f.calls.slice(0, 2), [['docker', 'image', 'inspect', 'img:1'], ['docker', 'pull', 'img:1']]);
  assert.equal(status(paths), 'ready');
  await r.stop();
});

test('a container that dies before listening writes failed and throws', async () => {
  const paths = tmpPaths();
  const run = () => ({ status: 0 });
  const spawnProc = (_p, name, _c, _a, _e, opts) => ({
    name, logFile: opts.logFile, exited: Promise.resolve(125), running: () => false, stop: async () => {},
  });
  await assert.rejects(startDockerRenderer(paths, { image: 'i', port: 1, run, spawnProc }), /exited before listening/);
  assert.equal(status(paths), 'failed');
});

test('markRendererDisabled writes disabled and says why in server.log', () => {
  const paths = tmpPaths();
  markRendererDisabled(paths, 'Docker is not installed');
  assert.equal(readFileSync(paths.rendererStatusFile, 'utf8'), 'disabled\n');
  assert.match(readFileSync(join(paths.logs, 'server.log'), 'utf8'), /HTML design is off: Docker is not installed/);
  assert.ok(existsSync(join(paths.logs, 'server.log')));
});

test('ready waits for an HTTP response, not just an accepted TCP connection', async () => {
  const paths = tmpPaths();
  const port = await freePort();
  const run = () => ({ status: 0 });
  let real;
  const spawnProc = (_p, name, _c, _a, _e, opts) => {
    const early = net.createServer((sock) => sock.destroy()).listen(port, '127.0.0.1');
    setTimeout(() => early.close(() => { real = http.createServer((_q, res) => { res.statusCode = 404; res.end(); }).listen(port, '127.0.0.1'); }), 600);
    return { name, logFile: opts.logFile, exited: new Promise(() => {}), running: () => true, stop: async () => {} };
  };
  const started = startDockerRenderer(paths, { image: 'i', port, run, spawnProc });
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(status(paths), 'downloading');
  await started;
  assert.equal(status(paths), 'ready');
  real.close();
});

test('a container that dies after ready marks failed; stop() does not', async () => {
  for (const viaStop of [false, true]) {
    const paths = tmpPaths();
    const port = await freePort();
    const f = fakes(port);
    const r = await startDockerRenderer(paths, { image: 'i', port, run: f.run, spawnProc: f.spawnProc });
    assert.equal(status(paths), 'ready');
    if (viaStop) await r.stop();
    else f.spawned.die(137);
    await r.exited;
    await new Promise((x) => setTimeout(x, 20));
    if (viaStop) assert.equal(status(paths), 'ready');
    else {
      assert.equal(status(paths), 'failed');
      assert.match(readFileSync(join(paths.logs, 'server.log'), 'utf8'), /renderer container exited \(137\)/);
    }
  }
});

// The launcher's front proxy shares the event loop with the renderer start: a pull that takes
// minutes must not stop it from answering.
test('the pull runs asynchronously: the event loop keeps turning while it lasts', async () => {
  const paths = tmpPaths();
  const port = await freePort();
  const f = fakes(port);
  let ticks = 0;
  const ticker = setInterval(() => ticks++, 10);
  const run = (cmd, args, opts) =>
    args[0] === 'pull'
      ? new Promise((resolve) => setTimeout(() => resolve(f.run(cmd, args, opts)), 300))
      : f.run(cmd, args, opts);
  try {
    const r = await startDockerRenderer(paths, { image: 'img:1', port, run, spawnProc: f.spawnProc });
    assert.ok(ticks >= 10, `only ${ticks} ticks during the pull`);
    assert.equal(status(paths), 'ready');
    await r.stop();
  } finally {
    clearInterval(ticker);
  }
});

test('runAsync resolves like spawnSync: exit status, or the spawn error', async () => {
  assert.deepEqual(await runAsync(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' }), { status: 3, signal: null });
  const missing = await runAsync('screen-spec-no-such-command', [], { stdio: 'ignore' });
  assert.equal(missing.error?.code, 'ENOENT');
  const slow = await runAsync(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore', timeout: 200 });
  assert.equal(slow.status, null);
  assert.equal(slow.signal, 'SIGTERM');
});

test('runAsync returns what a piped command printed', async () => {
  const r = await runAsync(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("permission denied"); process.exit(1)'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.deepEqual(r, { status: 1, signal: null, stdout: 'out', stderr: 'permission denied' });
});
