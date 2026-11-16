// Child processes the launcher runs (Next, realtime, Caddy): output appended to a file under logs/,
// a promise for their exit, and a stop that escalates (SIGTERM to SIGKILL; IPC disconnect to taskkill on Windows).
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, openSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';

const LOOPBACK = '127.0.0.1';
const CHILD_READY_TIMEOUT_MS = 60_000;
const CHILD_STOP_GRACE_MS = 10_000;
// Preloaded into Next and realtime: they exit when the launcher's IPC channel closes, which also
// happens when the launcher is SIGKILLed, so no orphan keeps a port or a database connection.
export const EXIT_WITH_LAUNCHER =
  "data:text/javascript,process.channel?.unref();process.on('disconnect',()=>process.exit(0))";

/** Windows: ends `pid` and every process under it. */
export function taskkillTree(pid) {
  spawnSync('taskkill', ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
}

/** Stops `child` and resolves once `exited` does. POSIX: SIGTERM, then SIGKILL after `graceMs`.
 * Windows has no signals (kill() is TerminateProcess): an IPC child is disconnected so it exits on
 * its own, and whatever is still alive after `graceMs` is taken down with its whole tree. */
export async function stopProcess(
  child,
  exited,
  { graceMs = CHILD_STOP_GRACE_MS, platform = process.platform, killTree = taskkillTree } = {},
) {
  const win = platform === 'win32';
  if (win) {
    let disconnected = false;
    if (child.connected) {
      try {
        child.disconnect();
        disconnected = true;
      } catch {
        // The channel closed between the check and the call: end it the hard way below.
      }
    }
    if (!disconnected) child.kill();
  } else {
    child.kill('SIGTERM');
  }
  const timer = setTimeout(() => (win ? killTree(child.pid) : child.kill('SIGKILL')), graceMs);
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}

function onlyDefined(env) {
  return Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
}

/** Spawns `command args` with exactly `env` (undefined values dropped), stdout and stderr appended
 * to logs/<logFile>, and an IPC channel when `ipc` is set. */
export function spawnLogged(paths, name, command, args, env, { ipc = false, logFile = 'server.log' } = {}) {
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  const logFd = openSync(join(paths.logs, logFile), 'a');
  let child;
  let spawnFailed = false;
  try {
    child = spawn(command, args, {
      env: onlyDefined(env),
      windowsHide: true,
      stdio: ['ignore', logFd, logFd, ...(ipc ? ['ipc'] : [])],
    });
  } finally {
    closeSync(logFd);
  }
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve(code ?? signal));
    child.once('error', (err) => {
      // ENOENT/EACCES: the process never existed, so there is no 'exit'.
      if (child.pid === undefined) {
        spawnFailed = true;
        try { appendFileSync(join(paths.logs, logFile), `${name}: could not start ${command}: ${err.message}\n`); } catch {}
      }
      resolve(err.message);
    });
  });
  return {
    name,
    child,
    exited,
    logFile,
    running: () => !spawnFailed && child.exitCode === null && child.signalCode === null,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
      await stopProcess(child, exited);
    },
  };
}

/** A Node script as a child of the launcher: it exits when the launcher goes away. */
export function spawnChild(paths, name, script, env) {
  return spawnLogged(paths, name, process.execPath, ['--import', EXIT_WITH_LAUNCHER, script], env, { ipc: true });
}

export const connects = (port, host = LOOPBACK) =>
  new Promise((resolve) => {
    const sock = net.connect(port, host);
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => resolve(false));
  });

/** Resolves once something accepts connections on host:port; rejects when `proc` exits first or
 * nothing listens within a minute. */
export async function waitForPort(proc, port, host = LOOPBACK) {
  const log = `logs/${proc.logFile ?? 'server.log'}`;
  const deadline = Date.now() + CHILD_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!proc.running()) throw new Error(`${proc.name} exited before listening (${await proc.exited}); see ${log}`);
    if (await connects(port, host)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${proc.name} did not listen within ${CHILD_READY_TIMEOUT_MS / 1000} s; see ${log}`);
}
