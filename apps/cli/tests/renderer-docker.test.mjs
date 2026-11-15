import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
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

test('dockerUsable explains each failure', () => {
  const run = (r) => () => r;
  assert.deepEqual(dockerUsable({ run: run({ status: 0, stdout: '27.0\n' }) }), { ok: true });
  assert.match(dockerUsable({ run: run({ error: Object.assign(new Error('x'), { code: 'ENOENT' }) }) }).reason, /^Docker is not installed$/);
  assert.match(
    dockerUsable({ run: run({ status: 1, stderr: 'permission denied while trying to connect' }) }).reason,
    /this user cannot use Docker \(add it to the docker group, then restart the service\)/,
  );
  assert.equal(dockerUsable({ run: run({ status: 1, stderr: 'Cannot connect to the Docker daemon' }) }).reason, 'Docker is not running');
  let seen;
  dockerUsable({ run: (cmd, args, opts) => { seen = [cmd, args, opts]; return { status: 0 }; } });
  assert.deepEqual(seen[1], ['info', '--format', '{{.ServerVersion}}']);
  assert.equal(seen[2].timeout, 10_000);
});

function fakes(port, { pullStatus = 0 } = {}) {
  const calls = [];
  const spawned = {};
  const run = (cmd, args, opts) => {
    calls.push([cmd, ...args]);
    return { status: args[0] === 'pull' ? pullStatus : 0 };
  };
  let server;
  const spawnProc = (_paths, name, cmd, args, env, opts) => {
    calls.push([cmd, ...args]);
    spawned.opts = { env, opts };
    server = net.createServer().listen(port, '127.0.0.1');
    let resolveExit;
    const exited = new Promise((r) => (resolveExit = r));
    return {
      name, logFile: opts.logFile, exited, running: () => true,
      async stop() { server.close(); resolveExit(0); },
    };
  };
  return { calls, spawned, run, spawnProc };
}

test('startDockerRenderer pulls, clears, runs, waits, and goes downloading then ready', async () => {
  const paths = tmpPaths();
  const port = await freePort();
  const f = fakes(port);
  const seen = [];
  const run = (cmd, args, opts) => {
    seen.push(status(paths));
    return f.run(cmd, args, opts);
  };
  const r = await startDockerRenderer(paths, { image: 'img:1', port, run, spawnProc: f.spawnProc });
  assert.deepEqual(seen, ['downloading', 'downloading']);
  assert.deepEqual(f.calls, [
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
  assert.equal(f.calls.length, 1);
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
