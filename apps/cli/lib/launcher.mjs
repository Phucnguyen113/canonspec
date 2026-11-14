// The local server: embedded Postgres, the Next app, realtime and the renderer, all on loopback
// behind one front proxy. One launcher per data home (launcher.lock); it stops on SIGTERM/SIGINT,
// when any child exits, or after idleMs with no traffic.
//
// server.json contract: `pid` names the launcher from the moment it holds the lock until it stops.
// `port` is cleared while starting and on stop, and written only once Next and realtime answer,
// so a reader that finds a port can use it (the front proxy answers health before that).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { ensureLocalUserAndKey } from './local-user.mjs';
import { relinkExternals } from './externals.mjs';
import { createFrontProxy } from './front-proxy.mjs';
import { migrate } from './migrate.mjs';
import { startPostgres, stopOrphanedPostgres } from './postgres.mjs';
import { ensureChromium, startRenderer } from './renderer.mjs';
import { acquireLock, readState, writeState } from './state.mjs';

const LOOPBACK = '127.0.0.1';
const PLUGIN_BUILD_ORIGIN = 'http://screen-spec-origin.invalid';
const CHILD_READY_TIMEOUT_MS = 60_000;
const CHILD_STOP_GRACE_MS = 10_000;
const STOP_WAIT_MS = 60_000;
// Preloaded into Next and realtime: they exit when the launcher's IPC channel closes, which also
// happens when the launcher is SIGKILLed, so no orphan keeps a port or a database connection.
const EXIT_WITH_LAUNCHER =
  "data:text/javascript,process.channel?.unref();process.on('disconnect',()=>process.exit(0))";

function log(paths, message) {
  try {
    mkdirSync(paths.logs, { recursive: true });
    appendFileSync(join(paths.logs, 'server.log'), `${new Date().toISOString()} [launcher] ${message}\n`);
  } catch {}
}

/** Generates whichever secret server.json lacks, never replacing one that exists. An unreadable
 * server.json stops here: regenerating would orphan encrypted Figma tokens and the bridge key. */
export function ensureSecrets(paths) {
  const state = readState(paths);
  if (!state && existsSync(paths.stateFile)) {
    throw new Error(
      `${paths.stateFile} is not readable JSON. It holds the keys for your local data, so ` +
        'screen-spec will not overwrite it: repair it, or delete it to start over with new keys.',
    );
  }
  const random = () => randomBytes(32).toString('base64');
  const missing = {};
  if (!state?.key) missing.key = `xfs_${randomBytes(32).toString('base64url')}`;
  if (!state?.nextauthSecret) missing.nextauthSecret = random();
  if (!state?.figmaKey) missing.figmaKey = random();
  if (!state?.actionsKey) missing.actionsKey = random();
  return Object.keys(missing).length ? writeState(paths, missing) : state;
}

// Ports for the children, all held at once so the three are distinct, then released for them.
async function reservePorts(count) {
  const servers = await Promise.all(
    Array.from({ length: count }, () => new Promise((resolve, reject) => {
      const s = net.createServer();
      s.once('error', reject);
      s.listen(0, LOOPBACK, () => resolve(s));
    })),
  );
  const ports = servers.map((s) => s.address().port);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}

async function listenFrontProxy(preferredPort, options) {
  try {
    return await createFrontProxy({ ...options, port: preferredPort });
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    return createFrontProxy({ ...options, port: 0 });
  }
}

function onlyDefined(env) {
  return Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
}

function spawnChild(paths, name, script, env) {
  const logFd = openSync(join(paths.logs, 'server.log'), 'a');
  const child = spawn(process.execPath, ['--import', EXIT_WITH_LAUNCHER, script], {
    env: onlyDefined(env),
    stdio: ['ignore', logFd, logFd, 'ipc'],
  });
  closeSync(logFd);
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve(code ?? signal));
    child.once('error', (err) => resolve(err.message));
  });
  return {
    name,
    child,
    exited,
    running: () => child.exitCode === null && child.signalCode === null,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), CHILD_STOP_GRACE_MS);
      await exited;
      clearTimeout(timer);
    },
  };
}

const connects = (port) =>
  new Promise((resolve) => {
    const sock = net.connect(port, LOOPBACK);
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => resolve(false));
  });

async function waitForPort(proc, port) {
  const deadline = Date.now() + CHILD_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (!proc.running()) throw new Error(`${proc.name} exited before listening (${await proc.exited}); see logs/server.log`);
    if (await connects(port)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${proc.name} did not listen within ${CHILD_READY_TIMEOUT_MS / 1000} s; see logs/server.log`);
}

/** Runs the local server in the foreground until it is told to stop, then cleans up. Returns at
 * once when another launcher holds the lock. */
export async function runLauncher({ paths, distDir, version, idleMs = 30 * 60_000, preferredPort = 3911 }) {
  mkdirSync(paths.logs, { recursive: true });
  const lock = acquireLock(paths);
  if (!lock) {
    log(paths, 'another launcher is running; exiting');
    return;
  }

  let stopReason = null;
  let wake;
  const stopRequested = new Promise((resolve) => (wake = resolve));
  const requestStop = (reason) => {
    if (stopReason) return;
    stopReason = reason;
    log(paths, `stopping: ${reason}`);
    wake();
  };
  const checkpoint = () => {
    if (stopReason) throw new Error(`stopped while starting: ${stopReason}`);
  };
  // The launcher owns SIGTERM/SIGINT while it runs. embedded-postgres registers handlers (via
  // exit-hook) that stop Postgres and call process.exit, which would cut the cleanup below
  // short and leave the lock, server.json and the children behind; they are set aside meanwhile.
  const signals = ['SIGTERM', 'SIGINT'];
  const foreign = signals.map((signal) => [signal, process.listeners(signal)]);
  for (const signal of signals) process.removeAllListeners(signal);
  const onSignal = (signal) => requestStop(signal);
  for (const signal of signals) process.on(signal, onSignal);

  const cleanups = []; // run last-in first-out
  let failed = false;
  let failure;
  try {
    const secrets = ensureSecrets(paths);
    // Holding the lock: nobody else serves this home, so any port in server.json is stale.
    writeState(paths, { pid: process.pid, port: undefined });
    log(paths, `starting screen-spec ${version}`);

    // Before anything spawns Next, and under the lock: relinking removes and recreates links.
    relinkExternals(join(distDir, 'app'));

    if (await stopOrphanedPostgres(paths)) log(paths, 'stopped the Postgres a killed launcher left running');
    const postgres = await startPostgres(paths).catch((err) => {
      // embedded-postgres rejects with undefined when the server will not start.
      throw err instanceof Error ? err : new Error(`Postgres did not start; see ${join(paths.logs, 'postgres.log')}`);
    });
    cleanups.push(() => postgres.stop());
    checkpoint();
    // migrate has no advisory lock of its own; the launcher lock makes it single-writer.
    const { applied } = await migrate(postgres.databaseUrl, join(distDir, 'migrations'));
    if (applied.length) log(paths, `applied ${applied.length} migration(s)`);
    await ensureLocalUserAndKey(postgres.databaseUrl, secrets.key);
    checkpoint();

    // NEXTAUTH_URL must name the front port Next is reached on (the local sign-in route and
    // Server Actions compare it with the Host header), and Next reads it at spawn. So the
    // children's ports are reserved, the front proxy binds its real port, and only then do
    // the children start with that port in their env.
    const [nextPort, realtimePort, rendererPort] = await reservePorts(3);
    let lastActivity = Date.now();
    const front = await listenFrontProxy(preferredPort, {
      nextPort,
      realtimePort,
      version,
      onActivity: () => { lastActivity = Date.now(); },
    });
    cleanups.push(() => front.close());

    mkdirSync(paths.uploads, { recursive: true });
    const base = { PATH: process.env.PATH, HOME: process.env.HOME };
    const appEnv = {
      ...base,
      NODE_ENV: 'production',
      HOSTNAME: LOOPBACK,
      DATABASE_URL: postgres.databaseUrl,
      NEXTAUTH_URL: `http://${LOOPBACK}:${front.port}`,
      NEXTAUTH_SECRET: secrets.nextauthSecret,
      FIGMA_TOKEN_ENCRYPTION_KEY: secrets.figmaKey,
      SCREEN_SPEC_LOCAL: '1',
      UPLOADS_DIR: paths.uploads,
      RENDERER_WS_URL: `ws://${LOOPBACK}:${rendererPort}`,
      RENDERER_STATUS_FILE: paths.rendererStatusFile,
      FIGMA_PLUGIN_DIST_DIR: join(distDir, 'figma-plugin'),
      FIGMA_PLUGIN_BUILD_ORIGIN: PLUGIN_BUILD_ORIGIN,
      REALTIME_PORT: realtimePort,
    };
    const children = [
      spawnChild(paths, 'realtime', join(distDir, 'realtime.mjs'), appEnv),
      spawnChild(paths, 'next', join(distDir, 'app', 'apps', 'web', 'server.js'), {
        ...appEnv,
        PORT: nextPort,
        NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: secrets.actionsKey,
      }),
    ];
    cleanups.push(() => Promise.all(children.map((c) => c.stop())));
    for (const c of children) c.exited.then((code) => requestStop(`${c.name} exited (${code})`));
    await Promise.all([waitForPort(children[0], realtimePort), waitForPort(children[1], nextPort)]);
    checkpoint();

    writeState(paths, { pid: process.pid, port: front.port, pgPort: postgres.port, version });
    log(paths, `serving on http://${LOOPBACK}:${front.port}`);

    // The renderer comes up whenever Chromium is there; Next already knows its fixed URL.
    let renderer = null;
    cleanups.push(() => renderer?.stop());
    ensureChromium(paths)
      .then(async (status) => {
        if (status !== 'ready' || stopReason) return;
        renderer = await startRenderer(paths, join(distDir, 'renderer'), { port: rendererPort, env: base });
        if (stopReason) await renderer.stop();
      })
      .catch((err) => {
        log(paths, `renderer failed: ${err?.message ?? err}`);
        try { writeFileSync(paths.rendererStatusFile, 'failed\n'); } catch {}
      });

    lastActivity = Date.now();
    const idleTimer = setInterval(() => {
      if (Date.now() - lastActivity >= idleMs && front.activeSockets() === 0) requestStop('idle');
    }, Math.max(100, Math.min(idleMs / 4, 60_000)));
    cleanups.push(() => clearInterval(idleTimer));

    await stopRequested;
  } catch (err) {
    failed = true;
    failure = err instanceof Error ? err : new Error(String(err));
    log(paths, `failed: ${failure.stack}`);
  } finally {
    for (const cleanup of cleanups.reverse()) {
      try {
        await cleanup();
      } catch (err) {
        log(paths, `cleanup failed: ${err?.message ?? err}`);
      }
    }
    try {
      // Never over an unreadable server.json (ensureSecrets refused it): that would drop its keys.
      if (readState(paths)) writeState(paths, { pid: undefined, port: undefined });
    } catch {}
    lock.release();
    for (const signal of signals) process.off(signal, onSignal);
    for (const [signal, listeners] of foreign) for (const listener of listeners) process.on(signal, listener);
    log(paths, 'stopped');
  }
  if (failed) throw failure;
}

function lockHolder(paths) {
  try {
    const pid = Number.parseInt(readFileSync(paths.lockFile, 'utf8'), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/** Stops the running launcher, if any, and waits until it has released the lock. Signals only a
 * live pid that both the lock and server.json name, so a stale file never hits another process. */
export async function stopServer(paths) {
  const pid = lockHolder(paths);
  if (!pid || pid !== readState(paths)?.pid || !alive(pid)) return false;
  process.kill(pid, 'SIGTERM');
  const deadline = Date.now() + STOP_WAIT_MS;
  while (lockHolder(paths) === pid && alive(pid)) {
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

/** Whether a server answers on the port server.json names, and what it reports. */
export async function serverStatus(paths) {
  const port = readState(paths)?.port;
  if (!port) return { running: false };
  try {
    const res = await fetch(`http://${LOOPBACK}:${port}/__screen-spec/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { running: false };
    const { version } = await res.json();
    return { running: true, port, version, renderer: rendererStatus(paths) };
  } catch {
    return { running: false };
  }
}
