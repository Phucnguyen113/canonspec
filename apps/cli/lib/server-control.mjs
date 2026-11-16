// Looking at and stopping the local server from another process (the bridge, `canonspec
// status`/`stop`). Kept apart from launcher.mjs so these processes load nothing of the database
// stack: embedded-postgres's exit-hook would take over their SIGINT and SIGTERM.
import { readFileSync } from 'node:fs';
import { liveLockHolder, readState } from './state.mjs';

const LOOPBACK = '127.0.0.1';
const STOP_WAIT_MS = 60_000;

const STOP_POLL_MS = 250;

/** Windows has no SIGTERM (process.kill is TerminateProcess, which skips the launcher's cleanup), so
 * the launcher is asked over its own front proxy. It is retried while the launcher is still
 * starting (no port in server.json yet) or the connection is refused. */
async function requestStopOverHttp(paths, pid, fetchImpl, holder) {
  const deadline = Date.now() + STOP_WAIT_MS;
  while (holder(paths) === pid) {
    const { port, key } = readState(paths) ?? {};
    if (port && key) {
      try {
        const res = await fetchImpl(`http://${LOOPBACK}:${port}/__canonspec/stop`, {
          method: 'POST',
          headers: { 'x-canonspec-stop': key },
          signal: AbortSignal.timeout(2000),
        });
        if (res.status === 202) return;
      } catch {
        // refused or timed out: the launcher is not listening yet
      }
    }
    if (Date.now() > deadline) throw new Error(`canonspec server (pid ${pid}) did not accept the stop request within ${STOP_WAIT_MS / 1000} s`);
    await new Promise((r) => setTimeout(r, STOP_POLL_MS));
  }
}

/** Stops the running launcher, if any, and waits until it has released the lock. Signals only a
 * live pid that both the lock and server.json name, so a stale file never hits another process. */
export async function stopServer(paths, { platform = process.platform, fetchImpl = fetch, holder = liveLockHolder } = {}) {
  const pid = holder(paths);
  if (!pid || pid !== readState(paths)?.pid) return false;
  if (platform === 'win32') await requestStopOverHttp(paths, pid, fetchImpl, holder);
  else process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + STOP_WAIT_MS;
  while (holder(paths) === pid) {
    if (Date.now() > deadline) throw new Error(`canonspec server (pid ${pid}) did not stop within ${STOP_WAIT_MS / 1000} s`);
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
    const res = await fetch(`http://${LOOPBACK}:${port}/__canonspec/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { running: false };
    const { version } = await res.json();
    return { running: true, port, version, renderer: rendererStatus(paths), mode };
  } catch {
    return { running: false };
  }
}
