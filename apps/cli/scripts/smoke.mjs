#!/usr/bin/env node
// Packed smoke test: installs the tarball the way a user would and drives the real thing.
// Usage: node scripts/smoke.mjs <path-to-canonspec-x.y.z.tgz> [--team]
// Needs no repo checkout. Exits 0 only when every step passed.
//
// Local mode (the default): the stdio bridge, a cold start, then backup, restore into a second
// data home and start there. With the browser (the default) it waits for the Chromium download,
// renders a tiny HTML design through preview_design_html, saves it (create_design_from_html) and
// reads its PNG back through get_design_image; CANONSPEC_SKIP_BROWSER=1 skips all of that. Either
// way it signs in through /api/local-session and downloads the screen's HTML export (with the
// design's PNG inlined when there is one).
//
// --team (Linux only): a team server as systemd would run it (`canonspec __serve`), with Caddy
// in front on unprivileged ports and its internal CA (team.json `test`), reached over HTTPS as
// spec.smoke.test. With CANONSPEC_SMOKE_RENDERER_IMAGE set, the renderer is that Docker image
// and one HTML design is rendered through it; without it the renderer must report `disabled`
// (no usable Docker). The server and all its children are stopped and the scratch directory is
// removed at the end, pass or fail.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const teamMode = argv.includes('--team');
const tarballArg = argv.find((a) => !a.startsWith('--'));
const tarball = tarballArg && resolve(tarballArg);
if (!tarball || argv.some((a) => a.startsWith('--') && a !== '--team')) {
  console.error('usage: node smoke.mjs <tarball> [--team]');
  process.exit(2);
}
if (teamMode && process.platform !== 'linux') {
  console.error('smoke.mjs --team runs on Linux only (Caddy and the team server are Linux-only).');
  process.exit(2);
}

const root = mkdtempSync(join(tmpdir(), 'canonspec-smoke-'));
const home = join(root, 'home');
// Installed where the docs install it, so `init` runs as the machine-wide install: anywhere else
// it would install itself again from npm (which the release being tested is not on yet).
const runtime = join(home, 'runtime');
const win = process.platform === 'win32';
const pkgDir = join(runtime, 'node_modules', 'canonspec');
// On Windows .bin\canonspec is an extensionless sh shim that Node cannot spawn: run the bin script
// through node instead.
const bin = win ? process.execPath : join(runtime, 'node_modules', '.bin', 'canonspec');
const binArgs = win ? [join(pkgDir, 'bin', 'canonspec.mjs')] : [];
// A HOME of its own with ~/.local/bin first on PATH: init links canonspec and cspec there, never
// on the PATH of the user running the smoke.
const userHome = join(root, 'user');
const userBin = join(userHome, '.local', 'bin');
mkdirSync(userBin, { recursive: true });
// On Windows init writes canonspec.cmd and cspec.cmd into %APPDATA%\npm when that folder is on PATH.
// The folder is not created here: on a machine with an MSI Node it is on PATH before the first
// `npm -g` makes it, and init has to create it.
const appData = join(root, 'appdata');
const npmShimDir = join(appData, 'npm');
const env = { ...process.env, CANONSPEC_HOME: home };
if (win) {
  // The inherited key is `Path` on Windows: overwrite that key, never add a second spelling.
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'Path';
  Object.assign(env, { USERPROFILE: userHome, APPDATA: appData, [pathKey]: `${npmShimDir}${delimiter}${env[pathKey] ?? ''}` });
} else {
  Object.assign(env, { HOME: userHome, PATH: `${userBin}${delimiter}${process.env.PATH ?? ''}` });
}
const withBrowser = process.env.CANONSPEC_SKIP_BROWSER !== '1';
const MCP_TIMEOUT_MS = 120_000; // cold start: Postgres initdb ~5 s, Next ~2 s, slower on CI runners
const RENDERER_TIMEOUT_MS = 600_000; // the Chromium download (~100 MB), or the renderer image pull
const TINY_HTML =
  '<!doctype html><html><body style="margin:0"><main data-design="Smoke" style="width:320px;height:200px;padding:16px">' +
  '<h1>Smoke</h1><button>OK</button></main></body></html>';

function pass(step) {
  console.log(`PASS ${step}`);
}

function expect(cond, message) {
  if (!cond) throw new Error(message);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(args, label, runEnv = env) {
  const r = spawnSync(bin, [...binArgs, ...args], { env: runEnv, encoding: 'utf8', timeout: 180_000, windowsHide: true });
  if (r.status !== 0) throw new Error(`${label} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

const status = (runEnv = env) => JSON.parse(run(['status', '--json'], 'status --json', runEnv));

function tailOf(file, chars = 4000) {
  return existsSync(file) ? readFileSync(file, 'utf8').slice(-chars) : `(no ${file})`;
}

const rendererLog = () => tailOf(join(home, 'logs', 'renderer.log'));

// npm-cli.js next to this Node (the same lookup as lib/npm.mjs, which is not in the tarball's
// reach before the install).
function npmCliJs() {
  const fromNpm = process.env.npm_execpath;
  if (fromNpm && /npm-cli\.c?js$/.test(fromNpm) && existsSync(fromNpm)) return fromNpm;
  const beside = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  expect(existsSync(beside), `npm-cli.js not found beside ${process.execPath}`);
  return beside;
}

// `skills install` from the installed package: its dist/skills, with setup/config.json beside the
// skills (they read cliVersion from <skill dir>/../setup/config.json).
function skillsInstall() {
  const dir = join(root, 'skills-target');
  mkdirSync(dir);
  run(['skills', 'install', '--agent', 'agents', '--dir', dir], 'skills install');
  for (const file of ['spec/SKILL.md', 'setup/config.json']) {
    expect(existsSync(join(dir, '.agents', 'skills', file)), `skills install did not write .agents/skills/${file}`);
  }
  pass('1b skills install --agent agents writes spec/SKILL.md and setup/config.json');
}

function install() {
  const npm = win ? { command: process.execPath, args: [npmCliJs()] } : { command: 'npm', args: [] };
  const r = spawnSync(npm.command, [...npm.args, 'install', '--prefix', runtime, tarball, '--no-audit', '--no-fund'], {
    encoding: 'utf8',
    timeout: 600_000,
    windowsHide: true,
  });
  expect(r.status === 0, `npm install failed\n${r.stdout}\n${r.stderr}`);
  pass('1 npm install --prefix');
}

// Spawns `canonspec mcp`, sends each request (one JSON line), and resolves to a map id -> response.
function mcpSession(messages) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, [...binArgs, 'mcp'], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const wantIds = new Set(messages.filter((m) => m.id !== undefined).map((m) => m.id));
    const replies = new Map();
    let buf = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`mcp session timed out; got ids [${[...replies.keys()]}]\n${stderr}`));
    }, MCP_TIMEOUT_MS);
    child.stderr.on('data', (d) => (stderr += d));
    child.stdout.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          clearTimeout(timer);
          child.kill('SIGKILL');
          return reject(new Error(`non-JSON on bridge stdout: ${line}`));
        }
        replies.set(msg.id, msg);
        if ([...wantIds].every((id) => replies.has(id))) {
          clearTimeout(timer);
          child.stdin.end();
          child.kill('SIGTERM');
          return resolvePromise(replies);
        }
      }
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    // Sent one at a time as lines; the bridge queues them while the server starts.
    for (const m of messages) child.stdin.write(JSON.stringify(m) + '\n');
  });
}

const toolText = (reply) => (reply.result?.content ?? []).map((c) => c.text ?? '').join('\n');
const toolFailed = (reply) => Boolean(reply.error || reply.result?.isError);
const call = (id, name, args = {}) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, arguments: args },
});
const init = [
  {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } },
  },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
];

// One tool call through a fresh bridge session; resolves to the JSON-RPC reply.
const bridgeTool = async (name, args) => (await mcpSession([...init, call(2, name, args)])).get(2);

// Waits until `status --json` reports the renderer ready (Chromium, or the team's Docker image).
async function waitForRenderer(log) {
  const deadline = Date.now() + RENDERER_TIMEOUT_MS;
  for (;;) {
    const { renderer } = status();
    if (renderer === 'ready') return;
    expect(renderer !== 'failed' && renderer !== 'disabled', `the renderer is ${renderer}\n${log()}`);
    expect(Date.now() < deadline, `the renderer was not ready within ${RENDERER_TIMEOUT_MS / 1000} s (${renderer})\n${log()}`);
    await sleep(2000);
  }
}

// Creates a screen and previews a tiny HTML design on it, through `tool` (the bridge or HTTPS).
// The status turns ready before the renderer may take connections, so the preview is tried a few
// times.
async function createSmokeScreen(projectId, tool) {
  const created = await tool('create_screen', { projectId, screenCode: 'SMOKE_001', name: 'Smoke' });
  const screenId = created.result?.structuredContent?.screenDbId;
  expect(screenId, `create_screen failed: ${JSON.stringify(created)}`);
  return screenId;
}

// Returns the screen's id.
async function renderStep(projectId, tool, log) {
  await waitForRenderer(log);
  const screenId = await createSmokeScreen(projectId, tool);
  let reply;
  for (let attempt = 0; attempt < 5; attempt++) {
    reply = await tool('preview_design_html', { screenId, html: TINY_HTML });
    if (!toolFailed(reply)) break;
    await sleep(3000);
  }
  expect(!toolFailed(reply), `preview_design_html failed: ${JSON.stringify(reply).slice(0, 2000)}\n${log()}`);
  const designs = reply.result.structuredContent?.designs ?? [];
  expect(designs.length === 1 && designs[0].width > 0 && designs[0].height > 0, `preview_design_html rendered no design: ${JSON.stringify(reply.result.structuredContent)}`);
  expect((reply.result.content ?? []).some((c) => c.type === 'image' && c.data), 'preview_design_html returned no image');
  return screenId;
}

// Saves the tiny HTML design on the screen and reads its PNG back from the data home's uploads
// (UPLOADS_DIR), as an agent would. Returns the design's id.
async function designImageStep(screenId, tool) {
  const created = await tool('create_design_from_html', { screenId, html: TINY_HTML });
  expect(!toolFailed(created), `create_design_from_html failed: ${JSON.stringify(created).slice(0, 2000)}`);
  const designId = created.result.structuredContent?.designs?.[0]?.id;
  expect(designId, `create_design_from_html returned no design: ${JSON.stringify(created.result.structuredContent)}`);
  const image = await tool('get_design_image', { designDbId: designId });
  expect(!toolFailed(image), `get_design_image failed: ${JSON.stringify(image).slice(0, 2000)}`);
  expect(
    (image.result.content ?? []).some((c) => c.type === 'image' && c.mimeType === 'image/png' && c.data),
    `get_design_image returned no PNG: ${JSON.stringify(image.result).slice(0, 1000)}`,
  );
  return designId;
}

// Signs in as a browser would (`canonspec ui`'s token link; the token is never printed) and
// downloads the screen's self-contained HTML export. With a design, its PNG must be inlined.
async function exportStep(projectId, screenId, withDesign) {
  const { port, uiToken } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
  expect(port && uiToken, 'server.json does not name the port and the UI token');
  const origin = `http://127.0.0.1:${port}`;
  const session = await fetch(`${origin}/api/local-session?token=${encodeURIComponent(uiToken)}`, { redirect: 'manual' });
  const cookies = session.headers.getSetCookie().map((c) => c.split(';')[0]);
  expect(session.status === 303 && cookies.length > 0, `/api/local-session answered ${session.status} without a session cookie`);
  const res = await fetch(`${origin}/vi/projects/${projectId}/screens/${screenId}/export/download`, {
    headers: { Cookie: cookies.join('; ') },
    redirect: 'manual',
  });
  const html = await res.text();
  expect(res.status === 200, `the screen export answered ${res.status}: ${html.slice(0, 500)}\n${tailOf(join(home, 'logs', 'server.log'))}`);
  expect(html.includes('<script>var SpecViewer='), 'the screen export lacks the viewer script');
  if (withDesign) expect(html.includes('data:image/png;base64,'), 'the screen export lacks the inlined design PNG');
}

// The Windows Postgres binaries' entry, resolved the way lib/postgres.mjs does, from the install.
function windowsPostgresEntry() {
  const fromPkg = createRequire(join(pkgDir, 'package.json'));
  return createRequire(fromPkg.resolve('embedded-postgres')).resolve('@embedded-postgres/windows-x64');
}

// Information only: Windows' 260-character path limit is what an installed package can hit.
function longestPath(dir) {
  let longest = dir.length;
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    longest = Math.max(longest, join(entry.parentPath ?? entry.path, entry.name).length);
  }
  return longest;
}

function onlyFile(dir, what) {
  const files = readdirSync(dir);
  expect(files.length === 1, `${what}: expected one file in ${dir}, found [${files}]`);
  const file = join(dir, files[0]);
  expect(statSync(file).size > 0, `${what}: ${file} is empty`);
  return file;
}

async function localSmoke() {
  const home2 = join(root, 'home2');
  // The second home never needs Chromium: it only has to start and list the restored project.
  const env2 = { ...env, CANONSPEC_HOME: home2, CANONSPEC_SKIP_BROWSER: '1' };
  try {
    install();
    skillsInstall();

    const initOut = JSON.parse(run(['init', '--json'], 'init --json'));
    expect(initOut && typeof initOut === 'object', 'init --json did not print an object');
    if (win) {
      expect(initOut.commands?.dir === npmShimDir, `init wrote its shims into ${initOut.commands?.dir}, not ${npmShimDir}`);
      const script = join(pkgDir, 'bin', 'canonspec.mjs');
      for (const name of ['canonspec.cmd', 'cspec.cmd']) {
        const text = readFileSync(join(npmShimDir, name), 'utf8');
        expect(text.includes(script), `${name} does not name ${script}:\n${text}`);
      }
      const viaCmd = spawnSync('cmd.exe', ['/d', '/s', '/c', 'cspec status'], { env, encoding: 'utf8', timeout: 60_000, windowsHide: true });
      expect(viaCmd.status === 0, `cmd.exe /c "cspec status" exited ${viaCmd.status}\n${viaCmd.stdout}\n${viaCmd.stderr}`);
      pass('2 init --json (canonspec.cmd and cspec.cmd in %APPDATA%\\npm; cspec status runs through cmd.exe)');
    } else {
      expect(initOut.commands?.dir === userBin, `init linked its commands into ${initOut.commands?.dir}, not ${userBin}`);
      for (const name of ['canonspec', 'cspec']) {
        const to = readlinkSync(join(userBin, name));
        expect(to === bin, `${name} links to ${to}, not ${bin}`);
      }
      pass('2 init --json (canonspec and cspec linked into ~/.local/bin)');
    }

    const first = await mcpSession([
      ...init,
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      call(3, 'create_project', { name: 'Smoke' }),
      call(4, 'list_projects'),
    ]);
    const names = (first.get(2).result?.tools ?? []).map((t) => t.name);
    expect(names.includes('list_projects'), `tools/list lacks list_projects: ${names}`);
    expect(!toolFailed(first.get(3)), `create_project failed: ${JSON.stringify(first.get(3))}`);
    expect(toolText(first.get(4)).includes('Smoke'), `list_projects lacks Smoke: ${toolText(first.get(4))}`);
    pass('3 mcp: initialize, tools/list, create_project, list_projects');

    const projectId = first.get(3).result.structuredContent.projectId;
    let screenId;
    if (withBrowser) {
      screenId = await renderStep(projectId, bridgeTool, rendererLog);
      pass('3b renderer ready; preview_design_html renders a tiny HTML design');
      await designImageStep(screenId, bridgeTool);
      pass('3c create_design_from_html; get_design_image reads its PNG from the data home');
    } else {
      screenId = await createSmokeScreen(projectId, bridgeTool);
      console.log('SKIP 3b render, 3c design image (CANONSPEC_SKIP_BROWSER=1)');
    }

    await exportStep(projectId, screenId, withBrowser);
    pass(`3d signed in through /api/local-session; screen HTML export has the viewer${withBrowser ? ' and the inlined PNG' : ''}`);

    run(['stop'], 'stop');
    const second = await mcpSession([...init, call(2, 'list_projects')]);
    expect(toolText(second.get(2)).includes('Smoke'), `Smoke lost after cold start: ${toolText(second.get(2))}`);
    pass('4 stop, cold start via mcp, Smoke still listed');

    const backupDir = join(root, 'backup');
    mkdirSync(backupDir);
    run(['backup', '--out', backupDir], 'backup');
    const archive = onlyFile(backupDir, 'backup');
    pass(`5 backup --out (${statSync(archive).size} bytes)`);

    run(['stop'], 'stop before restore');
    run(['restore', archive], 'restore into a second home', env2);
    run(['start'], 'start the second home', env2);
    const { projects } = JSON.parse(run(['project', 'list', '--json'], 'project list --json', env2));
    expect(projects.some((p) => p.name === 'Smoke'), `the restored home lacks Smoke: ${JSON.stringify(projects)}`);
    pass('6 stop, restore into a second home, start there, project list shows Smoke');

    run(['stop'], 'stop the second home', env2);
    pass('7 stop');
    if (win) {
      // No postgres.exe may be left on either data directory: pg_ctl status exits 3 for "no server".
      const { pg_ctl: pgCtl } = await import(pathToFileURL(windowsPostgresEntry()).href);
      for (const dir of [join(home, 'pgdata'), join(home2, 'pgdata')]) {
        const st = spawnSync(pgCtl, ['status', '-D', dir], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
        expect(st.status === 3, `postgres.exe still runs with ${dir} (pg_ctl status exited ${st.status})\n${st.stdout}`);
      }
      pass('7b no postgres.exe left on the smoke data directories');
      try {
        console.log(`longest path under runtime: ${longestPath(runtime)} characters`);
      } catch (e) {
        console.log(`longest path under runtime: not measured (${e.message})`);
      }
    }
    return true;
  } catch (e) {
    console.error(`FAIL ${e.message}`);
    return false;
  } finally {
    spawnSync(bin, [...binArgs, 'stop'], { env, timeout: 60_000, windowsHide: true });
    spawnSync(bin, [...binArgs, 'stop'], { env: env2, timeout: 60_000, windowsHide: true });
  }
}

// ---- team mode -------------------------------------------------------------------------------

const DOMAIN = 'spec.smoke.test';
const TEAM_PORT = 3911;
const HTTP_PORT = 18080;
const HTTPS_PORT = 18443;
const TEAM_START_TIMEOUT_MS = 300_000; // first start: initdb, migrations, Next, the Caddy download
const SERVE_STOP_TIMEOUT_MS = 90_000;
const RENDERER_CONTAINER = 'canonspec-renderer';

// One request through Caddy as a browser on https://spec.smoke.test would make it. Caddy's
// internal CA is not trusted here (skip_install_trust), hence rejectUnauthorized: false.
function viaCaddy({ method = 'GET', path, headers = {}, body }) {
  return new Promise((resolvePromise, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: HTTPS_PORT,
        servername: DOMAIN,
        method,
        path,
        headers: { Host: DOMAIN, ...headers },
        rejectUnauthorized: false,
        timeout: 120_000,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (text += d));
        res.on('end', () => resolvePromise({ status: res.statusCode, headers: res.headers, body: text }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error(`${method} ${path} timed out`)));
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// One MCP tool call over HTTPS with a bearer key (stateless: no session handshake); resolves to
// the JSON-RPC reply, from a JSON or an SSE response.
async function httpsTool(key, name, args = {}) {
  const res = await viaCaddy({
    method: 'POST',
    path: '/api/mcp',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify(call(1, name, args)),
  });
  expect(res.status === 200, `${name} over HTTPS answered ${res.status}: ${res.body.slice(0, 1000)}`);
  if (!String(res.headers['content-type'] ?? '').startsWith('text/event-stream')) return JSON.parse(res.body);
  const messages = res.body
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5)));
  const reply = messages.find((m) => m.id === 1);
  expect(reply, `${name} over HTTPS: no reply in the event stream: ${res.body.slice(0, 1000)}`);
  return reply;
}

function teamLogs() {
  return ['server.log', 'caddy.log', 'renderer.log', 'postgres.log']
    .map((name) => `==> logs/${name} <==\n${tailOf(join(home, 'logs', name), 3000)}`)
    .join('\n');
}

async function teamSmoke() {
  const image = process.env.CANONSPEC_SMOKE_RENDERER_IMAGE || null;
  const serveLog = join(root, 'serve.log');
  let serve = null;
  let serveExit = null;
  const serveExited = () => serveExit !== null;
  const waitServeExit = async (ms) => {
    const deadline = Date.now() + ms;
    while (!serveExited() && Date.now() < deadline) await sleep(200);
    return serveExited();
  };
  const logs = () => `==> serve.log <==\n${tailOf(serveLog, 3000)}\n${teamLogs()}`;
  try {
    install();

    mkdirSync(home, { recursive: true, mode: 0o700 });
    const team = {
      version: 1,
      domain: DOMAIN,
      proxy: 'caddy',
      port: TEAM_PORT,
      adminLogins: ['smoke'],
      githubClientId: 'smoke-github-client-id',
      githubClientSecret: 'smoke-github-client-secret',
      test: { tls: 'internal', httpPort: HTTP_PORT, httpsPort: HTTPS_PORT },
      ...(image ? { rendererImage: image } : {}),
    };
    writeFileSync(join(home, 'team.json'), `${JSON.stringify(team, null, 2)}\n`, { mode: 0o600 });

    // Its own process group, so the cleanup can reach every child even if the launcher hangs.
    const out = openSync(serveLog, 'a');
    serve = spawn(bin, ['__serve'], { env, detached: true, stdio: ['ignore', out, out] });
    closeSync(out);
    serve.once('exit', (code, signal) => (serveExit = code ?? signal));

    const deadline = Date.now() + TEAM_START_TIMEOUT_MS;
    let st;
    for (;;) {
      expect(!serveExited(), `__serve exited (${serveExit}) while starting\n${logs()}`);
      st = status();
      if (st.running) break;
      expect(Date.now() < deadline, `the team server did not start within ${TEAM_START_TIMEOUT_MS / 1000} s\n${logs()}`);
      await sleep(1000);
    }
    expect(st.mode === 'team' && st.url === `https://${DOMAIN}/`, `status is not the team server: ${JSON.stringify(st)}`);
    pass(`2 __serve: team server running (${st.version})`);

    // Caddy starts once the app answers; it may still be issuing the internal certificate.
    let health;
    for (;;) {
      expect(!serveExited(), `__serve exited (${serveExit})\n${logs()}`);
      health = await viaCaddy({ path: '/__canonspec/health' }).catch((err) => ({ status: 0, body: err.message }));
      if (health.status === 200) break;
      expect(Date.now() < deadline, `no HTTPS health through Caddy: ${health.status} ${health.body}\n${logs()}`);
      await sleep(1000);
    }
    expect(JSON.parse(health.body).version === st.version, `health through Caddy: ${health.body}`);
    pass('3 HTTPS health through Caddy as spec.smoke.test');

    // Smoke-only: a team makes its API keys in the web UI after a GitHub sign-in, which a smoke
    // cannot do. The installed package's own helper writes a key straight into the team database.
    const { pgPort, dbPassword, uiToken } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
    expect(pgPort && dbPassword, 'server.json does not name the team database (pgPort, dbPassword)');
    const { embeddedDatabaseUrl } = await import(pathToFileURL(join(pkgDir, 'lib', 'db-url.mjs')).href);
    const { ensureLocalUserAndKey } = await import(pathToFileURL(join(pkgDir, 'lib', 'local-user.mjs')).href);
    const key = `xfs_${randomBytes(32).toString('base64url')}`;
    await ensureLocalUserAndKey(embeddedDatabaseUrl(pgPort, dbPassword), key);
    pass('4 API key minted in the team database');

    const tool = (name, args) => httpsTool(key, name, args);
    const listed = await tool('list_projects');
    expect(!toolFailed(listed), `list_projects over HTTPS failed: ${JSON.stringify(listed)}`);
    const created = await tool('create_project', { name: 'Team smoke' });
    expect(!toolFailed(created), `create_project over HTTPS failed: ${JSON.stringify(created)}`);
    const projectId = created.result.structuredContent?.projectId;
    expect(projectId, `create_project returned no projectId: ${JSON.stringify(created.result)}`);
    expect(toolText(await tool('list_projects')).includes('Team smoke'), 'list_projects over HTTPS lacks Team smoke');
    pass('5 MCP over HTTPS: list_projects, create_project');

    const session = await viaCaddy({ path: `/api/local-session?token=${encodeURIComponent(uiToken ?? 'x')}` });
    expect(session.status === 404, `/api/local-session answered ${session.status} on a team server`);
    expect(!session.headers['set-cookie'], `/api/local-session set a cookie on a team server: ${session.headers['set-cookie']}`);
    pass('6 /api/local-session does not sign in (404, no cookie)');

    if (image) {
      await renderStep(projectId, tool, rendererLog);
      pass(`7 renderer ready (${image}); preview_design_html renders over HTTPS`);
    } else {
      let renderer;
      const until = Date.now() + 60_000;
      while ((renderer = status().renderer) !== 'disabled' && Date.now() < until) await sleep(1000);
      expect(renderer === 'disabled', `without a renderer image and Docker the renderer must be disabled, is ${renderer}\n${rendererLog()}`);
      pass('7 renderer disabled (CANONSPEC_SMOKE_RENDERER_IMAGE unset, no Docker)');
    }

    const backupDir = join(root, 'backup');
    mkdirSync(backupDir);
    run(['backup', '--out', backupDir], 'backup (team)');
    const archive = onlyFile(backupDir, 'team backup');
    pass(`8 backup --out (${statSync(archive).size} bytes)`);

    serve.kill('SIGTERM');
    expect(await waitServeExit(SERVE_STOP_TIMEOUT_MS), `__serve did not stop within ${SERVE_STOP_TIMEOUT_MS / 1000} s`);
    expect(serveExit === 0, `__serve exited ${serveExit} on SIGTERM\n${logs()}`);
    expect(!status().running, 'status still reports the team server running after it stopped');
    if (image) {
      const ps = spawnSync('docker', ['ps', '-q', '--filter', `name=^${RENDERER_CONTAINER}$`], { encoding: 'utf8' });
      expect(ps.status === 0 && ps.stdout.trim() === '', `the renderer container still runs after stop: ${ps.stdout}${ps.stderr}`);
    }
    pass('9 SIGTERM stops __serve and its children');
    return true;
  } catch (e) {
    console.error(`FAIL ${e.message}`);
    return false;
  } finally {
    if (serve && !serveExited()) {
      try { serve.kill('SIGTERM'); } catch {}
      if (!(await waitServeExit(SERVE_STOP_TIMEOUT_MS))) {
        console.error('__serve did not stop on SIGTERM: killing its process group');
        try { process.kill(-serve.pid, 'SIGKILL'); } catch {}
        await waitServeExit(10_000);
        // A launcher killed hard never stopped the container it started.
        if (image) spawnSync('docker', ['rm', '-f', RENDERER_CONTAINER], { stdio: 'ignore' });
      }
    }
  }
}

let ok = false;
try {
  console.log(`tarball: ${tarball}\nscratch: ${root}${teamMode ? '\nmode: team' : ''}`);
  ok = teamMode ? await teamSmoke() : await localSmoke();
} finally {
  // The team smoke cleans up whatever happens (its server is stopped by now); a failed local run
  // keeps its scratch for inspection.
  if (ok || teamMode) rmSync(root, { recursive: true, force: true });
  else console.error(`kept ${root} for inspection`);
}
process.exit(ok ? 0 : 1);
