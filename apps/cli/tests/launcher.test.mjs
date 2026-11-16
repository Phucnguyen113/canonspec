import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as nodeModule from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import http from 'node:http';
import net from 'node:net';
import pg from 'pg';
import { homePaths } from '../lib/paths.mjs';
import { processIdentity, readState, writeState } from '../lib/state.mjs';
import { ensureSecrets } from '../lib/launcher.mjs';
import { serverStatus, stopServer } from '../lib/server-control.mjs';
import { writeUiRedirect } from '../lib/commands.mjs';
import { headlessShellDir } from '../lib/renderer.mjs';

// The import probe (fixtures/import-probe.mjs) needs module.registerHooks, Node 22.15 and newer.
const noRegisterHooks = typeof nodeModule.registerHooks === 'function' ? false : `module.registerHooks needs Node 22.15+ (this is ${process.version})`;
const here = dirname(fileURLToPath(import.meta.url));
const distDir = join(here, '..', 'dist');
const launcherUrl = pathToFileURL(join(here, '..', 'lib', 'launcher.mjs')).href;
const pathsUrl = pathToFileURL(join(here, '..', 'lib', 'paths.mjs')).href;
const stubsUrl = pathToFileURL(join(here, 'fixtures', 'team-stubs.mjs')).href;
const VERSION = '0.0.0-launcher-test';
const needsDist = existsSync(join(distDir, 'build.json'))
  ? false
  : 'dist/ is missing: run `pnpm --filter canonspec build` first';

const tmpPaths = () => homePaths(mkdtempSync(join(tmpdir(), 'ss-launch-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// For races: an unref'd timer does not hold the test process open once the race is decided.
const deadline = (ms, value) => new Promise((r) => setTimeout(() => r(value), ms).unref());

// ---- Launcher processes -----------------------------------------------------------------------

const started = [];

// The launcher runs in its own process (it owns SIGTERM handling). Chromium is stubbed to
// "failed" through CANONSPEC_SKIP_BROWSER, which ensureChromium honours. Options that are not
// JSON: `dockerResult` is what the `docker` check returns; `stubs` swaps Docker and Caddy for
// fixtures/team-stubs.mjs. The process prints "[probe] embedded-postgres loaded" if it loads it.
function spawnLauncher(paths, opts = {}) {
  const script = `
    import * as nodeModule from 'node:module';
    nodeModule.registerHooks?.({
      resolve(specifier, context, nextResolve) {
        const resolved = nextResolve(specifier, context);
        if (resolved.url.includes('/node_modules/embedded-postgres/')) process.stderr.write('[probe] embedded-postgres loaded\\n');
        return resolved;
      },
    });
    const { runLauncher } = await import(${JSON.stringify(launcherUrl)});
    const { homePaths } = await import(${JSON.stringify(pathsUrl)});
    const { dockerResult, stubs, ...opts } = JSON.parse(process.env.LAUNCHER_TEST_OPTS);
    const paths = homePaths(process.env.CANONSPEC_HOME);
    if (dockerResult) opts.docker = () => dockerResult;
    if (stubs) Object.assign(opts, (await import(${JSON.stringify(stubsUrl)})).teamStubs(paths, stubs === true ? {} : stubs));
    try {
      await runLauncher({ paths, ...opts });
    } catch (err) {
      process.stderr.write(\`launcher failed: \${err.message}\\n\`);
      process.exitCode = 1;
    }
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      CANONSPEC_HOME: paths.home,
      CANONSPEC_SKIP_BROWSER: '1',
      // A developer's own settings must never reach the app.
      DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/not-this-one',
      LAUNCHER_TEST_OPTS: JSON.stringify({ distDir, version: VERSION, ...opts }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (c) => (output += c));
  child.stderr.on('data', (c) => (output += c));
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal)));
  const handle = { child, paths, exited, output: () => output };
  started.push(handle);
  return handle;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// Every process a test started goes away, even when the test failed half-way.
after(async () => {
  for (const { child, exited, paths } of started) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const code = await Promise.race([exited, deadline(15_000, 'timeout')]);
      if (code === 'timeout') child.kill('SIGKILL');
    }
    const pidFile = join(paths.pgData, 'postmaster.pid');
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').split('\n')[0]);
      if (Number.isInteger(pid) && pidAlive(pid)) process.kill(pid, 'SIGKILL');
    }
  }
});

async function health(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/__canonspec/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// Resolves with server.json once the launcher's front proxy answers health.
async function waitUntilServing(handle, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (handle.child.exitCode !== null) {
      throw new Error(`launcher exited with ${handle.child.exitCode}:\n${handle.output()}${serverLog(handle.paths)}`);
    }
    const state = readState(handle.paths);
    if (state?.pid && state.port && (await health(state.port))?.version === VERSION) return state;
    await sleep(250);
  }
  throw new Error(`launcher did not serve within ${timeoutMs} ms:\n${handle.output()}${serverLog(handle.paths)}`);
}

function serverLog(paths) {
  const file = join(paths.logs, 'server.log');
  return existsSync(file) ? `\n--- server.log ---\n${readFileSync(file, 'utf8').slice(-4000)}` : '';
}

async function exitsWithin(handle, ms) {
  return Promise.race([handle.exited, deadline(ms, 'still running')]);
}

const portRefused = (port) =>
  new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1');
    sock.once('connect', () => { sock.destroy(); resolve(false); });
    sock.once('error', () => resolve(true));
  });

// ---- HTTP and MCP helpers -----------------------------------------------------------------------

// Follows redirects by hand (fetch would drop Set-Cookie on the way), collecting cookies.
async function browse(port, path) {
  const cookies = new Map([['NEXT_LOCALE', 'vi']]);
  const visited = [];
  let url = new URL(path, `http://127.0.0.1:${port}`);
  for (let hop = 0; hop < 10; hop++) {
    visited.push(url.pathname);
    const cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(url, { redirect: 'manual', headers: cookie ? { cookie } : {} });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');
      cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
    }
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      url = new URL(location, url);
      continue;
    }
    return { status: res.status, body: await res.text(), cookies, visited };
  }
  throw new Error(`too many redirects: ${visited.join(' -> ')}`);
}

async function mcpPost(port, key, message, sessionId) {
  const res = await fetch(`http://127.0.0.1:${port}/api/mcp`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${key}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    },
    body: JSON.stringify(message),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`MCP ${message.method} -> ${res.status}: ${text}`);
  const session = res.headers.get('mcp-session-id') ?? sessionId;
  if (!text) return { session };
  const payloads = res.headers.get('content-type')?.includes('text/event-stream')
    ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)))
    : [JSON.parse(text)];
  return { session, body: payloads.find((p) => p.id === message.id) };
}

// initialize -> notifications/initialized -> the call, as an MCP client does.
async function mcpCall(port, key, method, params) {
  const init = await mcpPost(port, key, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'launcher-test', version: '0' } },
  });
  assert.ok(init.body?.result, `initialize failed: ${JSON.stringify(init.body)}`);
  await mcpPost(port, key, { jsonrpc: '2.0', method: 'notifications/initialized' }, init.session);
  const { body } = await mcpPost(port, key, { jsonrpc: '2.0', id: 2, method, params }, init.session);
  assert.ok(body?.result, `${method} failed: ${JSON.stringify(body)}`);
  return body.result;
}

// ---- Secrets (no dist needed) ------------------------------------------------------------------

// The database stack loads when a launcher runs, not on import: embedded-postgres's exit-hook
// takes over SIGINT/SIGTERM/beforeExit in any process that imports it.
test('importing the launcher module loads no database stack', { skip: noRegisterHooks }, () => {
  const probe = join(here, 'fixtures', 'import-probe.mjs');
  const report = JSON.parse(execFileSync(process.execPath, [probe, join(here, '..', 'lib', 'launcher.mjs')], { encoding: 'utf8' }));
  assert.deepEqual(report, { heavy: [], listeners: { SIGINT: 0, SIGTERM: 0, beforeExit: 0, exit: 0 } });
});

test('generates the secrets once and keeps them across restarts', () => {
  const paths = tmpPaths();
  const first = ensureSecrets(paths);
  assert.match(first.key, /^xfs_[A-Za-z0-9_-]{43}$/);
  assert.match(first.dbPassword, /^[A-Za-z0-9_-]{43}$/);
  assert.match(first.uiToken, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first.dbPassword, first.uiToken);
  for (const name of ['nextauthSecret', 'figmaKey', 'actionsKey']) {
    assert.equal(Buffer.from(first[name], 'base64').length, 32, name);
    assert.equal(first[name].length, 44, name);
  }
  assert.equal(statSync(paths.stateFile).mode & 0o777, 0o600);
  writeState(paths, { figmaKey: 'kept-as-is' });
  const second = ensureSecrets(paths);
  assert.equal(second.key, first.key);
  assert.equal(second.actionsKey, first.actionsKey);
  assert.equal(second.dbPassword, first.dbPassword);
  assert.equal(second.uiToken, first.uiToken);
  assert.equal(second.figmaKey, 'kept-as-is');
});

test('refuses to touch an unreadable server.json', () => {
  const paths = tmpPaths();
  writeFileSync(paths.stateFile, '{ not json');
  assert.throws(() => ensureSecrets(paths), /server\.json/);
  assert.equal(readFileSync(paths.stateFile, 'utf8'), '{ not json');
});

test('serverStatus counts a health answer only while the launcher named in server.json holds the lock', async () => {
  const paths = tmpPaths();
  const responder = http.createServer((req, res) => res.end(JSON.stringify({ version: VERSION })));
  await new Promise((r) => responder.listen(0, '127.0.0.1', r));
  const { port } = responder.address();
  try {
    // A launcher killed with SIGKILL leaves its pid, port and lock behind; something else answers.
    writeState(paths, { pid: 999999, port });
    writeFileSync(paths.lockFile, '999999');
    assert.deepEqual(await serverStatus(paths), { running: false });
    // A live lock holder that server.json does not name.
    writeFileSync(paths.lockFile, String(process.pid));
    assert.deepEqual(await serverStatus(paths), { running: false });
    writeState(paths, { pid: process.pid });
    assert.deepEqual(await serverStatus(paths), { running: true, port, version: VERSION, renderer: undefined, mode: 'local' });
    // What a team launcher wrote.
    writeState(paths, { mode: 'team' });
    assert.equal((await serverStatus(paths)).mode, 'team');
    // The pid is alive, but it is not the process that wrote the lock: a reused pid.
    const scheme = processIdentity(process.pid).split(':')[0];
    writeFileSync(paths.lockFile, `${process.pid}\n${scheme}:someone-else\n`);
    assert.deepEqual(await serverStatus(paths), { running: false });
    assert.equal(await stopServer(paths), false);
  } finally {
    responder.close();
  }
});

test('windows stopServer retries until the launcher accepts the stop request', async () => {
  const paths = tmpPaths();
  writeState(paths, { pid: 4242, key: 'secret-key' });
  const calls = [];
  // Alive until the stop request was accepted. The port is written only once the app answers,
  // so the first poll finds none.
  const holder = () => (calls.length >= 3 ? null : 4242);
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (calls.length <= 2) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    return { status: 202 };
  };
  setTimeout(() => writeState(paths, { port: 5555 }), 300);
  const realKill = process.kill;
  let killed = 0;
  process.kill = () => { killed++; return true; };
  try {
    assert.equal(await stopServer(paths, { platform: 'win32', fetchImpl, holder }), true);
  } finally {
    process.kill = realKill;
  }
  assert.equal(killed, 0);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].url, 'http://127.0.0.1:5555/__canonspec/stop');
  assert.equal(calls[2].init.method, 'POST');
  assert.equal(calls[2].init.headers['x-canonspec-stop'], 'secret-key');
});

test('the launcher stops on an unreadable server.json and leaves it as it was', async () => {
  const paths = tmpPaths();
  writeFileSync(paths.stateFile, '{ not json');
  const launcher = spawnLauncher(paths, { preferredPort: 0 });
  assert.equal(await exitsWithin(launcher, 10_000), 1);
  assert.match(launcher.output(), /server\.json is not readable JSON/);
  assert.equal(readFileSync(paths.stateFile, 'utf8'), '{ not json');
  assert.equal(existsSync(paths.lockFile), false);
});

// ---- The real launcher against dist/ -------------------------------------------------------------

test('starts, serves the sign-in redirect and MCP, then stops on SIGTERM', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  chmodSync(paths.home, 0o755); // as `npm install --prefix ~/.canonspec/runtime` leaves it
  const preferredPort = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
  const launcher = spawnLauncher(paths, { preferredPort });
  const state = await waitUntilServing(launcher);
  assert.equal(state.port, preferredPort);
  assert.equal(state.version, VERSION);
  assert.equal(state.pid, launcher.child.pid);
  assert.equal(state.mode, 'local');
  assert.ok(state.pgPort);
  // Other OS users of the machine can open nothing of the data home.
  for (const dir of [paths.home, paths.logs, paths.uploads, paths.browsers, paths.pgData]) {
    assert.equal(statSync(dir).mode & 0o777, 0o700, dir);
  }

  // Without the UI token the browser is told to run `canonspec ui`, and is not signed in.
  const bare = await browse(state.port, '/vi');
  assert.equal(bare.visited.at(-1), '/vi/signin', `visited ${bare.visited.join(' -> ')}`);
  assert.equal(bare.status, 200);
  assert.match(bare.body, /canonspec ui --open/);
  assert.equal(bare.cookies.get('next-auth.session-token'), undefined);
  const guessed = await browse(state.port, '/api/local-session?token=wrong');
  assert.equal(guessed.visited.at(-1), '/vi/signin', `visited ${guessed.visited.join(' -> ')}`);
  assert.equal(guessed.cookies.get('next-auth.session-token'), undefined);
  // The link `canonspec ui` opens: the route checks Host against NEXTAUTH_URL behind the real
  // proxy, and the token Next got from the launcher.
  const page = await browse(state.port, `/api/local-session?token=${state.uiToken}`);
  assert.ok(page.cookies.get('next-auth.session-token'), `cookies: ${[...page.cookies.keys()]}`);
  // A full page render signed in: Next runs without the build's stripped Server Actions key.
  assert.equal(page.status, 200, page.body.slice(0, 500));
  assert.match(page.body, /<html/i);
  // Another site's <img src> with the right token still mints nothing.
  const embedded = await fetch(`http://127.0.0.1:${state.port}/api/local-session?token=${state.uiToken}`, {
    redirect: 'manual',
    headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' },
  });
  assert.equal(embedded.status, 303);
  assert.equal(embedded.headers.get('location'), '/signin');
  assert.equal(embedded.headers.get('set-cookie'), null);

  const { tools } = await mcpCall(state.port, state.key, 'tools/list', {});
  assert.ok(tools.some((t) => t.name === 'list_projects'), tools.map((t) => t.name).join(','));

  launcher.child.kill('SIGTERM');
  assert.equal(await exitsWithin(launcher, 20_000), 0, launcher.output());
  assert.equal(existsSync(paths.lockFile), false);
  assert.equal(existsSync(join(paths.pgData, 'postmaster.pid')), false);
  const after = readState(paths);
  assert.equal(after.pid, undefined);
  assert.equal(after.key, state.key);
  assert.ok(await portRefused(state.port));
});

test('falls back to a free port when 3911 is taken', { skip: needsDist }, async () => {
  const blocker = net.createServer();
  await new Promise((resolve) => {
    blocker.once('error', resolve); // already taken by something else: just as good
    blocker.listen(3911, '127.0.0.1', resolve);
  });
  try {
    const paths = tmpPaths();
    const launcher = spawnLauncher(paths);
    const state = await waitUntilServing(launcher);
    assert.notEqual(state.port, 3911);
    assert.equal((await health(state.port))?.version, VERSION);
    launcher.child.kill('SIGTERM');
    assert.equal(await exitsWithin(launcher, 20_000), 0, launcher.output());
  } finally {
    blocker.close();
  }
});

test('stops itself after the idle timeout', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  const launcher = spawnLauncher(paths, { idleMs: 2000, preferredPort: 0 });
  const state = await waitUntilServing(launcher);
  assert.equal(await exitsWithin(launcher, 30_000), 0, launcher.output());
  assert.equal(existsSync(paths.lockFile), false);
  assert.equal(readState(paths).pid, undefined);
  assert.ok(await portRefused(state.port));
});

test('a second launcher exits while the first runs', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  const first = spawnLauncher(paths, { preferredPort: 0 });
  const state = await waitUntilServing(first);
  const second = spawnLauncher(paths, { preferredPort: 0 });
  assert.equal(await exitsWithin(second, 10_000), 0, second.output());
  assert.equal(readState(paths).pid, first.child.pid);
  assert.equal((await health(state.port))?.version, VERSION);
  first.child.kill('SIGTERM');
  assert.equal(await exitsWithin(first, 20_000), 0, first.output());
});

test('MCP create_project via the bridge key is attributed to the local admin', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  const launcher = spawnLauncher(paths, { preferredPort: 0 });
  const state = await waitUntilServing(launcher);
  const result = await mcpCall(state.port, state.key, 'tools/call', {
    name: 'create_project', arguments: { name: 'Launcher test project' },
  });
  assert.ok(!result.isError, JSON.stringify(result));
  const { projectId } = result.structuredContent;

  const db = new pg.Client({ host: '127.0.0.1', port: state.pgPort, user: 'canonspec', password: state.dbPassword, database: 'canonspec' });
  await db.connect();
  try {
    const { rows } = await db.query(
      `SELECT u.id, u.role, u.name FROM "ProjectMemberGrant" g JOIN "User" u ON u.id = g."userId" WHERE g."projectId" = $1`,
      [projectId],
    );
    assert.deepEqual(rows, [{ id: 'local-user', role: 'admin', name: 'Local' }]);
  } finally {
    await db.end();
  }
  launcher.child.kill('SIGTERM');
  assert.equal(await exitsWithin(launcher, 20_000), 0, launcher.output());
});

test('restarts cleanly after the launcher was killed with SIGKILL', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  const first = spawnLauncher(paths, { preferredPort: 0 });
  await waitUntilServing(first);
  const postmaster = Number(readFileSync(join(paths.pgData, 'postmaster.pid'), 'utf8').split('\n')[0]);
  first.child.kill('SIGKILL');
  await first.exited;
  assert.ok(pidAlive(postmaster), 'a SIGKILLed launcher leaves its Postgres running');

  const second = spawnLauncher(paths, { preferredPort: 0 });
  const state = await waitUntilServing(second);
  assert.equal(state.pid, second.child.pid);
  assert.equal(pidAlive(postmaster), false);
  second.child.kill('SIGTERM');
  assert.equal(await exitsWithin(second, 20_000), 0, second.output());
});

// The environment a process started with: /proc on Linux, `ps eww` on macOS (Next renames its
// own process title, which hides it from ps, so this reads the realtime child).
function startEnvNames(pid) {
  if (process.platform === 'linux') {
    return readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean).map((kv) => kv.split('=')[0]);
  }
  const out = execFileSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  return out.split(' ').filter((w) => /^[A-Z_][A-Z0-9_]*=/.test(w)).map((kv) => kv.split('=')[0]);
}

test('children get only the variables the launcher sets', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  const launcher = spawnLauncher(paths, { preferredPort: 0 });
  await waitUntilServing(launcher);
  const ps = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' });
  const realtime = ps.split('\n').map((l) => l.trim().split(/\s+/)).find(
    ([, ppid, ...cmd]) => Number(ppid) === launcher.child.pid && cmd.join(' ').includes('realtime.mjs'),
  );
  assert.ok(realtime, ps);
  const names = startEnvNames(Number(realtime[0])).filter((n) => !n.startsWith('NODE_CHANNEL_'));
  assert.deepEqual(names.sort(), [
    'DATABASE_URL', 'FIGMA_PLUGIN_BUILD_ORIGIN', 'FIGMA_PLUGIN_DIST_DIR', 'FIGMA_TOKEN_ENCRYPTION_KEY', 'HOME',
    'HOSTNAME', 'NEXTAUTH_SECRET', 'NEXTAUTH_URL', 'NODE_ENV', 'PATH', 'REALTIME_PORT', 'RENDERER_STATUS_FILE',
    'RENDERER_WS_URL', 'CANONSPEC_LOCAL', 'UPLOADS_DIR',
  ]);
  launcher.child.kill('SIGTERM');
  assert.equal(await exitsWithin(launcher, 20_000), 0, launcher.output());
});

test('a launcher whose lock was taken over leaves server.json to the new holder', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  const launcher = spawnLauncher(paths, { preferredPort: 0 });
  await waitUntilServing(launcher);
  // Another launcher judged this one's lock stale and took over (what a clock step did on Linux).
  writeFileSync(paths.lockFile, `${process.pid}\n${processIdentity(process.pid)}\n`);
  writeState(paths, { pid: process.pid, port: 1 });
  launcher.child.kill('SIGTERM');
  assert.equal(await exitsWithin(launcher, 20_000), 0, launcher.output());
  assert.equal(readState(paths).pid, process.pid);
  assert.equal(readState(paths).port, 1);
  assert.equal(readFileSync(paths.lockFile, 'utf8'), `${process.pid}\n${processIdentity(process.pid)}\n`);
});

test('serverStatus reports the running server and stopServer stops it', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  assert.deepEqual(await serverStatus(paths), { running: false });
  assert.equal(await stopServer(paths), false);
  const launcher = spawnLauncher(paths, { preferredPort: 0 });
  const state = await waitUntilServing(launcher);
  assert.deepEqual(await serverStatus(paths), { running: true, port: state.port, version: VERSION, renderer: 'failed', mode: 'local' });
  assert.equal(await stopServer(paths), true);
  assert.equal(existsSync(paths.lockFile), false);
  assert.equal(await exitsWithin(launcher, 5_000), 0, launcher.output());
  assert.deepEqual(await serverStatus(paths), { running: false });
});

// The headless shell a developer machine already has in Playwright's default cache, if any.
const cachedBrowsers = [join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')]
  .find((dir) => existsSync(join(headlessShellDir(dir), 'INSTALLATION_COMPLETE')));

// `canonspec ui --open` hands the browser a local file, never the token link; the file's
// redirect is a cross-site top-level navigation the route must still accept.
test('the redirect file ui --open writes signs a real browser in', {
  skip: needsDist || (cachedBrowsers ? false : 'no chromium-headless-shell for this playwright-core in the Playwright cache'),
}, async () => {
  const paths = tmpPaths();
  const launcher = spawnLauncher(paths, { preferredPort: 0 });
  const state = await waitUntilServing(launcher);
  const file = writeUiRedirect(paths, `http://127.0.0.1:${state.port}/api/local-session?token=${state.uiToken}`);
  process.env.PLAYWRIGHT_BROWSERS_PATH = cachedBrowsers;
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(pathToFileURL(file).href);
    await page.waitForURL((url) => url.protocol === 'http:' && !url.pathname.startsWith('/api/'), { timeout: 30_000 });
    assert.doesNotMatch(new URL(page.url()).pathname, /\/signin$/, page.url());
    const cookies = await context.cookies(`http://127.0.0.1:${state.port}`);
    assert.ok(cookies.some((c) => c.name === 'next-auth.session-token'), JSON.stringify(cookies.map((c) => c.name)));
  } finally {
    await browser.close();
  }
  launcher.child.kill('SIGTERM');
  assert.equal(await exitsWithin(launcher, 20_000), 0, launcher.output());
});

// ---- Team profile against dist/ (Docker and Caddy stubbed) -----------------------------------------

const DOMAIN = 'spec.example.com';
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
const teamConfig = (port, extra = {}) => ({
  version: 1,
  domain: DOMAIN,
  proxy: 'external',
  port,
  adminLogins: ['octocat'],
  githubClientId: 'team-test-client-id',
  githubClientSecret: 'team-test-client-secret',
  ...extra,
});

// A request with a Host header of our choosing (fetch does not let the caller set Host).
function hostGet(port, path, host) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.once('error', reject);
  });
}

const stubEvents = (paths) => {
  const file = join(paths.home, 'stub-events');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
};

test('team profile: serves the domain, never signs in locally, never stops when idle, stops on SIGTERM', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  const port = await freePort();
  const launcher = spawnLauncher(paths, {
    team: teamConfig(port),
    idleMs: 1500,
    dockerResult: { ok: false, reason: 'Docker is not installed' },
  });
  const state = await waitUntilServing(launcher);
  assert.equal(state.port, port);
  assert.equal(state.mode, 'team');
  assert.ok(state.pgPort);

  const viaDomain = await hostGet(port, '/__canonspec/health', DOMAIN);
  assert.equal(viaDomain.status, 200);
  assert.deepEqual(JSON.parse(viaDomain.body), { version: VERSION });
  assert.equal((await hostGet(port, '/__canonspec/health', `127.0.0.1:${port}`)).status, 200);
  assert.equal((await hostGet(port, '/__canonspec/health', 'elsewhere.example.com')).status, 403);

  // No local sign-in on a team server, whatever token is offered.
  const session = await hostGet(port, '/api/local-session?token=x', DOMAIN);
  assert.equal(session.headers['set-cookie'], undefined, JSON.stringify(session.headers));
  assert.ok(session.status >= 300, `status ${session.status}`);
  assert.ok(!(session.status < 400 && session.headers.location === '/'), `redirected to ${session.headers.location}`);

  // The children run without the local-mode switch and with the domain as MCP host.
  const ps = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' });
  const realtime = ps.split('\n').map((l) => l.trim().split(/\s+/)).find(
    ([, ppid, ...cmd]) => Number(ppid) === launcher.child.pid && cmd.join(' ').includes('realtime.mjs'),
  );
  assert.ok(realtime, ps);
  const names = startEnvNames(Number(realtime[0]));
  assert.ok(!names.includes('CANONSPEC_LOCAL'), names.join(','));
  assert.ok(names.includes('MCP_ALLOWED_HOSTS'), names.join(','));

  // Well past idleMs: a team server keeps serving.
  assert.equal(await exitsWithin(launcher, 5000), 'still running', launcher.output());
  assert.equal((await health(port))?.version, VERSION);
  // HTML design is reported off. Chromium was never looked for: with CANONSPEC_SKIP_BROWSER
  // ensureChromium would have written "failed".
  assert.equal(readFileSync(paths.rendererStatusFile, 'utf8'), 'disabled\n');
  assert.match(serverLog(paths), /HTML design is off: Docker is not installed/);

  launcher.child.kill('SIGTERM');
  assert.equal(await exitsWithin(launcher, 20_000), 0, launcher.output());
  assert.equal(existsSync(paths.lockFile), false);
  assert.equal(existsSync(join(paths.pgData, 'postmaster.pid')), false);
  assert.equal(readState(paths).pid, undefined);
  assert.ok(await portRefused(port));
});

test('team profile: a taken team port is an error, never another port', { skip: needsDist }, async () => {
  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const { port } = blocker.address();
  try {
    const paths = tmpPaths();
    const launcher = spawnLauncher(paths, { team: teamConfig(port), dockerResult: { ok: false, reason: 'Docker is not running' } });
    assert.equal(await exitsWithin(launcher, 90_000), 1, launcher.output());
    assert.match(launcher.output(), new RegExp(`launcher failed: Port ${port} is in use; canonspec serve needs it \\(team\\.json "port"\\)\\.\\n`));
    assert.equal(existsSync(paths.lockFile), false);
    assert.equal(existsSync(join(paths.pgData, 'postmaster.pid')), false);
  } finally {
    blocker.close();
  }
});

test('team profile with Caddy and Docker: a team databaseUrl starts no Postgres; SIGTERM stops Caddy and the renderer first', { skip: needsDist }, async () => {
  // A local launcher's database stands in for the team's own Postgres.
  const local = spawnLauncher(tmpPaths(), { preferredPort: 0 });
  const db = await waitUntilServing(local);
  if (!noRegisterHooks) assert.match(local.output(), /\[probe\] embedded-postgres loaded/);
  const databaseUrl = `postgresql://canonspec:${encodeURIComponent(db.dbPassword)}@127.0.0.1:${db.pgPort}/canonspec`;

  const paths = tmpPaths();
  const port = await freePort();
  const launcher = spawnLauncher(paths, { team: teamConfig(port, { proxy: 'caddy', databaseUrl }), stubs: true });
  const state = await waitUntilServing(launcher);
  assert.equal(state.mode, 'team');
  assert.equal(state.pgPort, undefined);
  assert.equal(existsSync(paths.pgData), false);
  if (!noRegisterHooks) assert.doesNotMatch(launcher.output(), /embedded-postgres/);

  // The renderer is the Docker image of this version; Caddy proxies the domain.
  for (let i = 0; i < 100 && stubEvents(paths).length < 3; i++) await sleep(100);
  const events = stubEvents(paths);
  assert.equal(events.length, 3, events.join('\n'));
  assert.ok(events.some((e) => /^renderer:start \S+ \d+$/.test(e) && e.split(' ')[1] === `ghcr.io/phucnguyen113/canonspec-renderer:${VERSION}`), events.join('\n'));
  assert.equal(events.filter((e) => e === 'caddy:ensure').length, 1);
  assert.ok(events.indexOf('caddy:ensure') < events.findIndex((e) => e.startsWith(`caddy:start ${DOMAIN} `)), events.join('\n'));
  assert.equal(readFileSync(paths.rendererStatusFile, 'utf8'), 'ready\n');

  launcher.child.kill('SIGTERM');
  assert.equal(await exitsWithin(launcher, 20_000), 0, launcher.output());
  assert.deepEqual(stubEvents(paths).slice(3), ['caddy:stop postgres-down', 'renderer:stop postgres-down']);
  assert.equal(existsSync(paths.lockFile), false);
  // The team's database is the operator's: still up.
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  await client.end();

  local.child.kill('SIGTERM');
  assert.equal(await exitsWithin(local, 20_000), 0, local.output());
});

test('team profile: Caddy exiting stops the launcher with a failure, after the renderer and before Postgres', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  const launcher = spawnLauncher(paths, { team: teamConfig(await freePort(), { proxy: 'caddy' }), stubs: true });
  await waitUntilServing(launcher);
  let caddy;
  for (let i = 0; i < 100 && !caddy; i++) {
    caddy = stubEvents(paths).find((e) => e.startsWith('caddy:start '));
    if (!caddy) await sleep(100);
  }
  assert.ok(caddy, stubEvents(paths).join('\n'));
  for (let i = 0; i < 100 && !stubEvents(paths).some((e) => e.startsWith('renderer:start ')); i++) await sleep(100);
  process.kill(Number(caddy.split(' ').at(-1)), 'SIGKILL');
  // systemd restarts the service only when it fails (Restart=on-failure).
  assert.equal(await exitsWithin(launcher, 20_000), 1, launcher.output());
  assert.match(launcher.output(), /launcher failed: caddy exited \(SIGKILL\)/);
  assert.deepEqual(stubEvents(paths).filter((e) => e.includes(':stop')), ['caddy:stop postgres-up', 'renderer:stop postgres-up']);
  assert.equal(existsSync(join(paths.pgData, 'postmaster.pid')), false);
  assert.equal(existsSync(paths.lockFile), false);
});

test('team profile: a Caddy that cannot be set up fails the launcher, and a renderer that comes up afterwards is stopped', { skip: needsDist }, async () => {
  const paths = tmpPaths();
  // ensureCaddy rejects while the renderer's pull is still running; the renderer then starts a
  // real process. Unstopped, that process would keep __serve alive and systemd would never retry.
  const launcher = spawnLauncher(paths, { team: teamConfig(await freePort(), { proxy: 'caddy' }), stubs: { caddyFails: true } });
  assert.equal(await exitsWithin(launcher, 60_000), 1, launcher.output());
  assert.match(launcher.output(), /launcher failed: Downloading Caddy failed: HTTP 503/);
  const events = stubEvents(paths);
  assert.deepEqual(
    events.map((e) => e.split(' ')[0]),
    ['caddy:ensure', 'renderer:pull', 'renderer:start', 'renderer:stop'],
    events.join('\n'),
  );
  assert.equal(existsSync(paths.lockFile), false);
  assert.equal(existsSync(join(paths.pgData, 'postmaster.pid')), false);
});
