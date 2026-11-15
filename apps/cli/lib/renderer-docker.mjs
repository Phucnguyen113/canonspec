// Team servers never run Chromium on the host: the renderer is the isolated Docker image on
// loopback (flags mirror docker-compose.yml `renderer:`), or HTML design is reported as disabled.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { appendFileSync, closeSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnLogged } from './child.mjs';

export const RENDERER_IMAGE_REPO = 'ghcr.io/phucnguyen113/screen-spec-renderer';
export const CONTAINER_NAME = 'screen-spec-renderer';
const DOCKER_INFO_TIMEOUT_MS = 10_000;
// After a reboot the service can start before the Docker daemon answers: "not running" is tried
// again this many times in all, this far apart, before HTML design is reported off.
const DOCKER_INFO_ATTEMPTS = 6;
const DOCKER_INFO_RETRY_MS = 5000;
const NOT_RUNNING = 'Docker is not running';
const INSPECT_TIMEOUT_MS = 30_000;
const PULL_TIMEOUT_MS = 15 * 60_000;
const READY_TIMEOUT_MS = 60_000;

export const rendererImage = (version, team) => team?.rendererImage ?? `${RENDERER_IMAGE_REPO}:${version}`;

const dockerEnv = () => ({ PATH: process.env.PATH, HOME: process.env.HOME });

// An unref'd wait: a launcher that is shutting down never stays up for it.
const idle = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

function dockerInfoResult(r) {
  if (r.error?.code === 'ENOENT') return { ok: false, reason: 'Docker is not installed' };
  if (!r.error && r.status === 0) return { ok: true };
  if (/permission denied/i.test(String(r.stderr ?? ''))) {
    return { ok: false, reason: 'this user cannot use Docker (add it to the docker group, then restart the service)' };
  }
  return { ok: false, reason: NOT_RUNNING };
}

/** `{ ok: true }`, or `{ ok: false, reason }`. Asynchronous (the front proxy shares this event
 * loop). A daemon that is not running yet is asked again, DOCKER_INFO_ATTEMPTS times in all,
 * unless `stopping()`; a missing Docker or a user without access is final at once. */
export async function dockerUsable({ run = runAsync, sleep = idle, stopping = () => false } = {}) {
  for (let attempt = 1; ; attempt++) {
    const result = dockerInfoResult(
      await run('docker', ['info', '--format', '{{.ServerVersion}}'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: DOCKER_INFO_TIMEOUT_MS,
        env: dockerEnv(),
      }),
    );
    if (result.ok || result.reason !== NOT_RUNNING || attempt >= DOCKER_INFO_ATTEMPTS || stopping()) return result;
    await sleep(DOCKER_INFO_RETRY_MS);
    if (stopping()) return result;
  }
}

export function dockerRunArgs({ image, port }) {
  return [
    'run', '--rm', '--init', '--name', CONTAINER_NAME,
    '-p', `127.0.0.1:${port}:3100`,
    '--shm-size', '1g',
    '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges:true',
    '--read-only',
    '--tmpfs', '/tmp',
    '-e', 'HOME=/tmp',
    image,
  ];
}

function logLine(paths, file, line) {
  try {
    mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
    appendFileSync(join(paths.logs, file), `${line}\n`);
  } catch {}
}

function writeStatus(paths, value) {
  mkdirSync(dirname(paths.rendererStatusFile), { recursive: true, mode: 0o700 });
  writeFileSync(paths.rendererStatusFile, `${value}\n`);
}

export function markRendererDisabled(paths, reason) {
  writeStatus(paths, 'disabled');
  logLine(paths, 'server.log', `HTML design is off: ${reason}`);
}

/** spawnSync's `{ status, signal }` or `{ error }`, without blocking: the launcher's front proxy
 * shares this event loop, and a pull can take minutes. With stdout or stderr piped, also what it
 * printed there (`stdout`, `stderr`), once both are closed. */
export function runAsync(command, args, { stdio = 'ignore', env, timeout } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio, env, timeout });
    const out = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) child[name]?.setEncoding('utf8').on('data', (c) => (out[name] += c));
    const piped = Boolean(child.stdout || child.stderr);
    child.once('error', (error) => resolve({ status: null, signal: null, error }));
    child.once(piped ? 'close' : 'exit', (status, signal) => resolve(piped ? { status, signal, ...out } : { status, signal }));
  });
}

/** Pulls and runs the renderer image published on 127.0.0.1:<port>; resolves once it listens.
 * `run` may return a result or a promise of one. */
export async function startDockerRenderer(paths, { image, port, run = runAsync, spawnProc = spawnLogged }) {
  const fail = (message) => {
    logLine(paths, 'renderer.log', message);
    try { writeStatus(paths, 'failed'); } catch (err) { logLine(paths, 'renderer.log', `could not write renderer status: ${err.message}`); }
    return new Error(message);
  };
  writeStatus(paths, 'downloading');
  // Pulled only when missing (compose's pull_policy: missing): the default tag is the CLI version,
  // so an image already here is the right one. A restart then needs no registry, and an image
  // built or loaded on the server (team.json rendererImage) runs without one. A check that fails
  // or times out goes on to the pull.
  const inspect = await run('docker', ['image', 'inspect', image], {
    stdio: 'ignore',
    env: dockerEnv(),
    timeout: INSPECT_TIMEOUT_MS,
  });
  if (!inspect.error && inspect.status === 0) {
    logLine(paths, 'renderer.log', `using the local image ${image} (not pulled)`);
  } else {
    mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
    const logFd = openSync(join(paths.logs, 'renderer.log'), 'a');
    let pull;
    try {
      pull = await run('docker', ['pull', image], {
        stdio: ['ignore', logFd, logFd],
        env: dockerEnv(),
        timeout: PULL_TIMEOUT_MS,
      });
    } finally {
      closeSync(logFd);
    }
    if (pull.error || pull.status !== 0) {
      throw fail(`docker pull ${image} failed (${pull.error?.message ?? `exit ${pull.status ?? pull.signal}`}); see logs/renderer.log`);
    }
  }
  await run('docker', ['rm', '-f', CONTAINER_NAME], { stdio: 'ignore', env: dockerEnv() });
  const proc = spawnProc(paths, 'renderer', 'docker', dockerRunArgs({ image, port }), dockerEnv(), {
    logFile: 'renderer.log',
  });
  try {
    await waitForHttp(proc, port);
  } catch (err) {
    await stopContainer(run, proc);
    throw fail(err.message);
  }
  writeStatus(paths, 'ready');
  let stopping = false;
  proc.exited.then((code) => {
    if (stopping) return;
    logLine(paths, 'server.log', `renderer container exited (${code})`);
    try { writeStatus(paths, 'failed'); } catch {}
  });
  return {
    exited: proc.exited,
    stop() {
      stopping = true;
      return stopContainer(run, proc);
    },
  };
}

// The published port accepts TCP (docker-proxy) before the renderer inside listens, so ready
// means an HTTP response of any status.
const httpResponds = (port) =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 2000 }, (res) => { res.resume(); resolve(true); });
    req.once('error', () => resolve(false));
    req.once('timeout', () => { req.destroy(); resolve(false); });
  });

async function waitForHttp(proc, port) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!proc.running()) throw new Error(`${proc.name} exited before listening (${await proc.exited}); see logs/renderer.log`);
    if (await httpResponds(port)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${proc.name} did not answer HTTP within ${READY_TIMEOUT_MS / 1000} s; see logs/renderer.log`);
}

async function stopContainer(run, proc) {
  await run('docker', ['stop', '-t', '10', CONTAINER_NAME], { stdio: 'ignore', env: dockerEnv() });
  await proc.stop();
}
