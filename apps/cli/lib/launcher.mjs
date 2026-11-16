// The local server: embedded Postgres, the Next app, realtime and the renderer, all on loopback
// behind one front proxy. One launcher per data home (launcher.lock); it stops on SIGTERM/SIGINT,
// when any child exits, or after idleMs with no traffic. serverStatus/stopServer, for other
// processes, live in server-control.mjs.
//
// The team profile (`team`, from team.json; run by systemd through `canonspec __serve`) differs
// in: the front proxy on team.json's port and domain, the team's own database when it names one,
// the renderer as the Docker image (never Chromium on the host), Caddy in front when asked, no idle
// stop, and a child exiting is a failure, so systemd (Restart=on-failure) starts it again.
//
// The database stack (embedded-postgres, pg) is imported inside runLauncher, never at module
// load: embedded-postgres installs exit-hook, which takes over SIGINT, SIGTERM and beforeExit in
// any process that merely imports it.
//
// server.json contract: `pid` names the launcher from the moment it holds the lock until it stops.
// `port` is cleared while starting and on stop, and written only once Next and realtime answer,
// so a reader that finds a port can use it (the front proxy answers health before that).
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { appEnvironment, systemEnv } from './app-env.mjs';
import { ensureCaddy, startCaddy } from './caddy.mjs';
import { spawnChild, waitForPort } from './child.mjs';
import { relinkExternals } from './externals.mjs';
import { createFrontProxy } from './front-proxy.mjs';
import { dockerUsable, markRendererDisabled, rendererImage, startDockerRenderer } from './renderer-docker.mjs';
import { ensureChromium, probeChromium, startRenderer } from './renderer.mjs';
import { acquireLock, ensurePrivateDirs, readState, writeState } from './state.mjs';

const LOOPBACK = '127.0.0.1';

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
        'canonspec will not overwrite it: repair it. Deleting it starts over with new keys, and ' +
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
  // Opens the web UI: /api/local-session signs a browser in only with it (`canonspec ui`).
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

// Caddy or the operator's nginx points at team.json's port: a taken port is an error, never a
// fallback.
async function listenTeamFrontProxy(team, options) {
  try {
    return await createFrontProxy({ ...options, port: team.port, publicHost: team.domain });
  } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err;
    throw new Error(`Port ${team.port} is in use; canonspec serve needs it (team.json "port").`);
  }
}

/** Runs the local server, or with `team` the team server, in the foreground until it is told to
 * stop, then cleans up. Returns at once when another launcher holds the lock (local), or throws
 * (team: systemd tries again). `docker`, `dockerRenderer` and `caddy` are for tests. */
export async function runLauncher({
  paths,
  distDir,
  version,
  team = null,
  idleMs = 30 * 60_000,
  preferredPort = 3911,
  docker = dockerUsable,
  dockerRenderer = startDockerRenderer,
  caddy = { ensureCaddy, startCaddy },
}) {
  // First of all: importing embedded-postgres installs exit-hook's signal handlers, which the
  // launcher sets aside below while it runs. A team with its own database never loads it.
  const embedded = !team?.databaseUrl;
  const [postgresStack, { migrate }, localUser] = await Promise.all([
    embedded ? import('./postgres.mjs') : null,
    import('./migrate.mjs'),
    team ? null : import('./local-user.mjs'),
  ]);
  ensurePrivateDirs(paths);
  const lock = acquireLock(paths);
  if (!lock) {
    log(paths, 'another launcher is running; exiting');
    if (team) throw new Error(`Another canonspec process (a server or a restore) is using ${paths.home}.`);
    return;
  }

  let stopReason = null;
  let crash = null; // team: why a child's exit stopped the server
  let wake;
  const stopRequested = new Promise((resolve) => (wake = resolve));
  const requestStop = (reason) => {
    if (stopReason) return;
    stopReason = reason;
    log(paths, `stopping: ${reason}`);
    wake();
  };
  // A child that exits on its own stops the server; for a team server that is a failure.
  const childExited = (name, code) => {
    const reason = `${name} exited (${code})`;
    if (team && !stopReason) crash = reason;
    requestStop(reason);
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
    log(paths, `starting canonspec ${version}`);

    // Before anything spawns Next, and under the lock: relinking removes and recreates links.
    relinkExternals(join(distDir, 'app'));

    let postgres = null;
    if (embedded) {
      const { startPostgres, stopOrphanedPostgres } = postgresStack;
      if (await stopOrphanedPostgres(paths)) log(paths, 'stopped the Postgres a killed launcher left running');
      postgres = await startPostgres(paths, { password: secrets.dbPassword }).catch((err) => {
        // embedded-postgres rejects with undefined when the server will not start.
        throw err instanceof Error ? err : new Error(`Postgres did not start; see ${join(paths.logs, 'postgres.log')}`);
      });
      cleanups.push(() => postgres.stop());
      checkpoint();
    }
    const databaseUrl = postgres ? postgres.databaseUrl : team.databaseUrl;
    // migrate has no advisory lock of its own; the launcher lock makes it single-writer (a team
    // database is this server's alone).
    const { applied } = await migrate(databaseUrl, join(distDir, 'migrations'));
    if (applied.length) log(paths, `applied ${applied.length} migration(s)`);
    // A team signs in with GitHub and makes its keys in the web UI: no local user.
    if (!team) await localUser.ensureLocalUserAndKey(databaseUrl, secrets.key);
    checkpoint();

    // NEXTAUTH_URL must name the front port Next is reached on (the local sign-in route and
    // Server Actions compare it with the Host header), and Next reads it at spawn. So the
    // children's ports are reserved, the front proxy binds its real port, and only then do
    // the children start with that port in their env.
    const [nextPort, realtimePort, rendererPort] = await reservePorts(3);
    let lastActivity = Date.now();
    const proxyOptions = {
      nextPort,
      realtimePort,
      version,
      onActivity: () => { lastActivity = Date.now(); },
      ...(team ? {} : { stopKey: secrets.key, onStop: () => requestStop('stop request') }),
    };
    const front = team ? await listenTeamFrontProxy(team, proxyOptions) : await listenFrontProxy(preferredPort, proxyOptions);
    cleanups.push(() => front.close());

    const base = systemEnv();
    const env = appEnvironment({
      paths,
      distDir,
      secrets,
      ports: { front: front.port, next: nextPort, realtime: realtimePort, renderer: rendererPort },
      databaseUrl,
      team,
    });
    const children = [
      spawnChild(paths, 'realtime', join(distDir, 'realtime.mjs'), env.realtime),
      spawnChild(paths, 'next', join(distDir, 'app', 'apps', 'web', 'server.js'), env.next),
    ];
    cleanups.push(() => Promise.all(children.map((c) => c.stop())));
    for (const c of children) c.exited.then((code) => childExited(c.name, code));
    await Promise.all([waitForPort(children[0], realtimePort), waitForPort(children[1], nextPort)]);
    checkpoint();

    writeState(paths, {
      pid: process.pid,
      port: front.port,
      pgPort: postgres?.port,
      version,
      mode: team ? 'team' : 'local',
    });
    log(paths, `serving on http://${LOOPBACK}:${front.port}${team ? ` for https://${team.domain}` : ''}`);

    // The renderer comes up whenever Chromium is there and starts; Next already knows its fixed
    // URL. A renderer that dies later only marks itself failed (startRenderer): the rest of the
    // app keeps serving.
    let renderer = null;
    cleanups.push(() => renderer?.stop());
    if (team) {
      startTeamRenderer({
        paths, team, version, port: rendererPort, docker, dockerRenderer,
        // A failure (Caddy, say) sets no stopReason: a renderer that comes up after it, its
        // cleanup already run, must be stopped too, or it would keep this process alive and
        // systemd would never start the service again.
        stopping: () => stopReason || failed,
        started: (r) => { renderer = r; },
      });
      // Caddy last: it is the door from the internet, so it opens once the app answers, and
      // closes first.
      if (team.proxy === 'caddy') {
        const binary = await caddy.ensureCaddy(paths);
        checkpoint();
        const proxy = caddy.startCaddy(paths, { binary, team });
        cleanups.push(() => proxy.stop());
        proxy.exited.then((code) => childExited('caddy', code));
        log(paths, `caddy serves https://${team.domain}`);
      }
    } else {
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
    }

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
  if (crash) throw new Error(crash);
}

/** The team renderer: the Docker image on loopback when Docker is usable, else HTML design is
 * reported off. Never rejects: a renderer that fails leaves the app serving (startDockerRenderer
 * marks it failed). `started` gets the running renderer unless the launcher is stopping by then. */
async function startTeamRenderer({ paths, team, version, port, docker, dockerRenderer, stopping, started }) {
  try {
    const usable = await docker({ stopping });
    if (!usable.ok) {
      markRendererDisabled(paths, usable.reason);
      return;
    }
    if (stopping()) return;
    const renderer = await dockerRenderer(paths, { image: rendererImage(version, team), port });
    // Stopping while the image was pulled: the cleanup may have run already and found nothing.
    if (stopping()) await renderer.stop();
    else started(renderer);
  } catch (err) {
    log(paths, `renderer failed: ${err?.message ?? err}`);
  }
}
