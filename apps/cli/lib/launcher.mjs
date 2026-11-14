// The local server: embedded Postgres, the Next app, realtime and the renderer, all on loopback
// behind one front proxy. One launcher per data home (launcher.lock); it stops on SIGTERM/SIGINT,
// when any child exits, or after idleMs with no traffic. serverStatus/stopServer, for other
// processes, live in server-control.mjs.
//
// The database stack (embedded-postgres, pg) is imported inside runLauncher, never at module
// load: embedded-postgres installs exit-hook, which takes over SIGINT, SIGTERM and beforeExit in
// any process that merely imports it.
//
// server.json contract: `pid` names the launcher from the moment it holds the lock until it stops.
// `port` is cleared while starting and on stop, and written only once Next and realtime answer,
// so a reader that finds a port can use it (the front proxy answers health before that).
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { relinkExternals } from './externals.mjs';
import { createFrontProxy } from './front-proxy.mjs';
import { ensureChromium, probeChromium, startRenderer } from './renderer.mjs';
import { acquireLock, ensurePrivateDirs, readState, writeState } from './state.mjs';

const LOOPBACK = '127.0.0.1';
const PLUGIN_BUILD_ORIGIN = 'http://screen-spec-origin.invalid';
const CHILD_READY_TIMEOUT_MS = 60_000;
const CHILD_STOP_GRACE_MS = 10_000;
// Preloaded into Next and realtime: they exit when the launcher's IPC channel closes, which also
// happens when the launcher is SIGKILLed, so no orphan keeps a port or a database connection.
const EXIT_WITH_LAUNCHER =
  "data:text/javascript,process.channel?.unref();process.on('disconnect',()=>process.exit(0))";

function log(paths, message) {
  try {
    mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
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
        'screen-spec will not overwrite it: repair it. Deleting it starts over with new keys, and ' +
        'the existing database (pgdata/) can then no longer be opened.',
    );
  }
  const random = () => randomBytes(32).toString('base64');
  const missing = {};
  if (!state?.key) missing.key = `xfs_${randomBytes(32).toString('base64url')}`;
  if (!state?.nextauthSecret) missing.nextauthSecret = random();
  if (!state?.figmaKey) missing.figmaKey = random();
  if (!state?.actionsKey) missing.actionsKey = random();
  // The embedded Postgres role's password (postgres.mjs moves an install off the old fixed one).
  if (!state?.dbPassword) missing.dbPassword = randomBytes(32).toString('base64url');
  // Opens the web UI: /api/local-session signs a browser in only with it (`screen-spec ui`).
  if (!state?.uiToken) missing.uiToken = randomBytes(32).toString('base64url');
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
  // First of all: importing embedded-postgres installs exit-hook's signal handlers, which the
  // launcher sets aside below while it runs.
  const [{ startPostgres, stopOrphanedPostgres }, { migrate }, { ensureLocalUserAndKey }] = await Promise.all([
    import('./postgres.mjs'),
    import('./migrate.mjs'),
    import('./local-user.mjs'),
  ]);
  ensurePrivateDirs(paths);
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
    const postgres = await startPostgres(paths, { password: secrets.dbPassword }).catch((err) => {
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
        // Next alone signs browsers in (/api/local-session); realtime never needs it.
        SCREEN_SPEC_UI_TOKEN: secrets.uiToken,
      }),
    ];
    cleanups.push(() => Promise.all(children.map((c) => c.stop())));
    for (const c of children) c.exited.then((code) => requestStop(`${c.name} exited (${code})`));
    await Promise.all([waitForPort(children[0], realtimePort), waitForPort(children[1], nextPort)]);
    checkpoint();

    writeState(paths, { pid: process.pid, port: front.port, pgPort: postgres.port, version });
    log(paths, `serving on http://${LOOPBACK}:${front.port}`);

    // The renderer comes up whenever Chromium is there and starts; Next already knows its fixed
    // URL. A renderer that dies later only marks itself failed (startRenderer): the rest of the
    // app keeps serving.
    let renderer = null;
    cleanups.push(() => renderer?.stop());
    const rendererDir = join(distDir, 'renderer');
    ensureChromium(paths)
      .then(async (status) => {
        if (status !== 'ready' || stopReason) return;
        if (!(await probeChromium(paths, rendererDir, { env: base }))) {
          log(paths, 'Chromium did not start; see logs/renderer.log');
          return;
        }
        if (stopReason) return;
        renderer = await startRenderer(paths, rendererDir, { port: rendererPort, env: base });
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
      // Nor once another launcher has taken the lock over: pid and port are its own by then.
      if (lock.held() && readState(paths)) writeState(paths, { pid: undefined, port: undefined });
    } catch {}
    lock.release();
    for (const signal of signals) process.off(signal, onSignal);
    for (const [signal, listeners] of foreign) for (const listener of listeners) process.on(signal, listener);
    log(paths, 'stopped');
  }
  if (failed) throw failure;
}
