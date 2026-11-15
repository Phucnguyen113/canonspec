// Looking at and stopping the local server from another process (the bridge, `screen-spec
// status`/`stop`). Kept apart from launcher.mjs so these processes load nothing of the database
// stack: embedded-postgres's exit-hook would take over their SIGINT and SIGTERM.
import { readFileSync } from 'node:fs';
import { liveLockHolder, readState } from './state.mjs';

const LOOPBACK = '127.0.0.1';
const STOP_WAIT_MS = 60_000;

/** Stops the running launcher, if any, and waits until it has released the lock. Signals only a
 * live pid that both the lock and server.json name, so a stale file never hits another process. */
export async function stopServer(paths) {
  const pid = liveLockHolder(paths);
  if (!pid || pid !== readState(paths)?.pid) return false;
  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + STOP_WAIT_MS;
  while (liveLockHolder(paths) === pid) {
    if (Date.now() > deadline) throw new Error(`screen-spec server (pid ${pid}) did not stop within ${STOP_WAIT_MS / 1000} s`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return true;
}

function rendererStatus(paths) {
  try {
    return readFileSync(paths.rendererStatusFile, 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Whether a server answers on the port server.json names, and what it reports; `mode` is the
 * launcher's profile, "local" or "team". Only while the launcher server.json names is alive and
 * holds the lock: a SIGKILLed launcher leaves its port behind, and whatever answers there later
 * is not this server. */
export async function serverStatus(paths) {
  const { pid, port, mode = 'local' } = readState(paths) ?? {};
  if (!port || !pid || liveLockHolder(paths) !== pid) return { running: false };
  try {
    const res = await fetch(`http://${LOOPBACK}:${port}/__screen-spec/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { running: false };
    const { version } = await res.json();
    return { running: true, port, version, renderer: rendererStatus(paths), mode };
  } catch {
    return { running: false };
  }
}
