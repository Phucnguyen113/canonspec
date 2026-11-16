// The lifecycle benchmark's Canonspec server (spec §8.4): the `canonspec` CLI of this branch, packed
// and installed fresh into a data home (~/.canonspec by default), started once per batch and reset
// to the same empty state before every run. Everything here goes through the surfaces a user's
// install has: the CLI, its HTTP MCP endpoint (as `canonspec project …` calls it) and, for what only
// a person may do in the web UI (approve a screen, set a project's spec language), the same server
// actions the UI posts, signed in the way `canonspec ui` signs a browser in. No model call.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, '..', '..', '..', '..', '..');
export const CLI_DIR = join(REPO_ROOT, 'apps', 'cli');
export const DEFAULT_HOME = join(homedir(), '.canonspec');
const LOOPBACK = '127.0.0.1';
const MARKER = 'lifecycle-harness.json';
const RENDERER_TIMEOUT_MS = 15 * 60 * 1000;

export function cliPaths(home = DEFAULT_HOME) {
  const runtime = join(home, 'runtime');
  return {
    home,
    runtime,
    bin: join(runtime, 'node_modules', '.bin', 'canonspec'),
    pkg: join(runtime, 'node_modules', 'canonspec'),
    marker: join(home, MARKER),
    baselineDir: join(home, 'lifecycle-baseline'),
  };
}

// The environment a CLI call (the harness's or an agent session's) gets: the data home when it is not
// the default (the kit's setup skill only knows ~/.canonspec), and CANONSPEC_INSTALL_SPEC = the batch's
// tarball, so any self-install or upgrade the CLI runs installs this build, never the npm registry
// (the CLI is unpublished).
export function cliEnv(home, { tarball, base = process.env } = {}) {
  const env = { ...base };
  if (resolve(home) !== resolve(DEFAULT_HOME)) env.CANONSPEC_HOME = home;
  else delete env.CANONSPEC_HOME;
  if (tarball) env.CANONSPEC_INSTALL_SPEC = tarball;
  return env;
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

// ---- install --------------------------------------------------------------------------------------

// Builds apps/cli (Next standalone app, renderer, …) and packs it. Minutes; no model call.
export function packCli(outDir) {
  mkdirSync(outDir, { recursive: true });
  execFileSync('pnpm', ['--filter', 'canonspec', 'build'], { cwd: REPO_ROOT, stdio: 'inherit' });
  const out = execFileSync('npm', ['pack', '--pack-destination', outDir], { cwd: CLI_DIR, encoding: 'utf8' });
  const name = out.trim().split('\n').at(-1).trim();
  const file = join(outDir, name);
  if (!existsSync(file)) throw new Error(`npm pack printed ${name}, but ${file} is missing`);
  return file;
}

// Runs the installed CLI. Throws with its output when it fails.
export function cli(home, args, { env = process.env, tarball, timeout = 300_000 } = {}) {
  const { bin } = cliPaths(home);
  const r = spawnSync(bin, args, { env: cliEnv(home, { tarball, base: env }), encoding: 'utf8', timeout });
  if (r.error || r.status !== 0) throw new Error(`canonspec ${args.join(' ')} failed (${r.error?.message ?? `exit ${r.status}`})\n${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim());
  return r.stdout;
}
const cliJson = (home, args, o) => JSON.parse(cli(home, [...args, '--json'], o));

export function readMarker(home) {
  const f = cliPaths(home).marker;
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
}

// What `run` does before its first run: a data home this harness installed is reused (a resumed
// batch); one it did not install is refused (it holds someone's data); no home → a fresh install.
export function installState(home) {
  if (!existsSync(home)) return 'absent';
  const marker = readMarker(home);
  if (marker && existsSync(marker.baseline)) return 'ours';
  return readdirSync(home).length ? 'foreign' : 'absent';
}

// A fresh install from `tarball`, as the CLI's own self-install does it (`npm install --prefix
// <home>/runtime <CANONSPEC_INSTALL_SPEC>`), then `init`, the renderer's Chromium, and a backup of
// the empty server: the baseline every run starts from. Writes the marker last.
export async function installFresh(home, tarball, { env = process.env, log = console.log } = {}) {
  const state = installState(home);
  if (state === 'foreign') throw new Error(`${home} exists and was not installed by the lifecycle harness: it may hold real data. Remove it yourself, or pass another --canonspec-home.`);
  const { runtime, baselineDir, marker } = cliPaths(home);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  log(`installing ${tarball} into ${runtime}`);
  const npm = spawnSync('npm', ['install', '--prefix', runtime, tarball, '--no-audit', '--no-fund'], { env: cliEnv(home, { tarball, base: env }), stdio: 'inherit', timeout: 1_200_000 });
  if (npm.error || npm.status !== 0) throw new Error(`npm install failed (${npm.error?.message ?? `exit ${npm.status}`})`);
  const init = cliJson(home, ['init'], { env, tarball });
  log(`canonspec ${init.version} at ${init.url}; waiting for the renderer`);
  await waitRenderer(home, { env });
  mkdirSync(baselineDir, { recursive: true });
  cli(home, ['backup', '--out', baselineDir], { env });
  const files = readdirSync(baselineDir);
  if (files.length !== 1) throw new Error(`expected one baseline backup in ${baselineDir}, found ${files.join(', ') || 'none'}`);
  const info = { tarball, tarballSha256: sha256(tarball), version: init.version, installedAt: new Date().toISOString(), baseline: join(baselineDir, files[0]) };
  writeFileSync(marker, JSON.stringify(info, null, 2) + '\n');
  return info;
}

export async function waitRenderer(home, { env = process.env, timeoutMs = RENDERER_TIMEOUT_MS } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const s = cliJson(home, ['status'], { env });
    if (s.renderer === 'ready') return s;
    if (s.renderer === 'failed' || s.renderer === 'disabled') throw new Error(`the renderer is ${s.renderer}; see canonspec logs`);
    if (Date.now() > deadline) throw new Error(`the renderer was not ready within ${timeoutMs / 1000} s (${s.renderer})`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

// Every run starts from the same server: the empty baseline restored (stop, restore --force, start).
export async function resetServer(home, { env = process.env } = {}) {
  const marker = readMarker(home);
  if (!marker) throw new Error(`${home} has no ${MARKER}: install first`);
  cli(home, ['stop'], { env });
  cli(home, ['restore', marker.baseline, '--force'], { env });
  cli(home, ['start'], { env });
  await waitRenderer(home, { env });
}

// ---- the server's own surfaces --------------------------------------------------------------------

export function serverInfo(home) {
  const s = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
  if (!s.port || !s.key || !s.uiToken) throw new Error(`${home}/server.json lacks port, key or uiToken`);
  return { port: s.port, key: s.key, uiToken: s.uiToken, origin: `http://${LOOPBACK}:${s.port}` };
}

async function* sseMessages(body) {
  let buffer = '';
  let data = [];
  const decoder = new TextDecoder();
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.search(/\r?\n/)) !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + (buffer[nl] === '\r' ? 2 : 1));
      if (line === '') { if (data.length) yield JSON.parse(data.join('\n')); data = []; } else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
    }
  }
  if (data.length) yield JSON.parse(data.join('\n'));
}

// One MCP tool call over HTTP with the bridge key, the way `canonspec project …` makes it. Returns the
// structured result; a tool error throws.
export async function mcpCall(home, name, args = {}) {
  const { origin, key } = serverInfo(home);
  const res = await fetch(`${origin}/api/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  if (!res.ok) throw new Error(`${name}: the server answered ${res.status}: ${(await res.text()).trim().slice(0, 300)}`);
  let reply;
  if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) { for await (const m of sseMessages(res.body)) if (m.id === 1) reply = m; } else reply = await res.json();
  if (!reply) throw new Error(`${name}: no answer`);
  if (reply.error) throw new Error(`${name}: ${reply.error.message}`);
  if (reply.result.isError) throw new Error(`${name}: ${(reply.result.content ?? []).map((c) => c.text).join(' ')}`);
  return reply.result.structuredContent ?? JSON.parse(reply.result.content[0].text);
}

// A signed-in web session, as a browser gets one from the link `canonspec ui` prints.
export async function uiSession(home) {
  const { origin, uiToken } = serverInfo(home);
  const res = await fetch(`${origin}/api/local-session?token=${encodeURIComponent(uiToken)}`, { redirect: 'manual' });
  const cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  if (res.status !== 303 || !cookies.length) throw new Error(`/api/local-session answered ${res.status} without a session cookie`);
  return cookies.join('; ');
}

// The server action the web UI calls, found by name in the installed app's server reference manifest,
// and the URL of a page that hosts it (its route with `params` filled in).
export function findAction(manifest, exportedName, params = {}) {
  for (const [id, entry] of Object.entries(manifest.node ?? {})) {
    if (entry.exportedName !== exportedName) continue;
    for (const worker of Object.keys(entry.workers ?? {})) {
      const segs = worker.replace(/^app\//, '').replace(/\/page$/, '').split('/');
      const filled = segs.map((s) => { const m = s.match(/^\[(\w+)\]$/); return m ? (m[1] === 'locale' ? 'en' : params[m[1]]) : s; });
      if (filled.every((s) => s !== undefined)) return { id, path: `/${filled.join('/')}` };
    }
  }
  throw new Error(`no server action ${exportedName} on a page reachable with ${Object.keys(params).join(', ') || 'no params'}`);
}

// The action's result in a React Server Components reply: the row (`<id>:<json>`) holding an object
// with `success`.
export function parseActionReply(text) {
  for (const line of String(text).split('\n')) {
    const m = line.match(/^[0-9a-f]+:(\{.*\})\s*$/);
    if (!m) continue;
    try { const o = JSON.parse(m[1]); if (o && typeof o === 'object' && 'success' in o) return o; } catch { /* another row */ }
  }
  throw new Error(`no action result in: ${String(text).slice(0, 300)}`);
}

export async function callAction(home, exportedName, params, args, { cookie } = {}) {
  const { origin } = serverInfo(home);
  const manifestFile = join(cliPaths(home).pkg, 'dist', 'app', 'apps', 'web', '.next', 'server', 'server-reference-manifest.json');
  const { id, path } = findAction(JSON.parse(readFileSync(manifestFile, 'utf8')), exportedName, params);
  const res = await fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'Next-Action': id, Accept: 'text/x-component', 'Content-Type': 'text/plain;charset=UTF-8', Origin: origin, Cookie: cookie ?? (await uiSession(home)) },
    body: JSON.stringify(args.map((a) => (a === undefined ? '$undefined' : a))),
    redirect: 'manual',
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`${exportedName}: ${path} answered ${res.status}: ${text.slice(0, 300)}`);
  return parseActionReply(text);
}

// The run's own project, created through the CLI's route (MCP create_project) and, for a spec
// language other than the default, switched in the project settings action as a person would.
export async function createProject(home, { name, language }) {
  const { projectId } = await mcpCall(home, 'create_project', { name });
  const { projects } = await mcpCall(home, 'list_projects');
  const p = projects.find((x) => x.id === projectId);
  if (!p) throw new Error(`created project ${projectId} is not in list_projects`);
  const current = { languages: p.languages, primaryLanguage: p.primaryLanguage };
  if (language && (current.primaryLanguage !== language || current.languages.length !== 1)) {
    const r = await callAction(home, 'updateProjectLanguages', { projectId }, [projectId, { languages: [language], primaryLanguage: language }, current]);
    if (!r.success) throw new Error(`updateProjectLanguages: ${r.error}`);
  }
  return projectId;
}

// What a reviewer does in the web UI before phase 3: every screen of the project to approved
// (draft → submit, acknowledging incomplete items as the UI's checkbox does → approve). The agent
// cannot: MCP has no approve, and its submit refuses an incomplete screen.
export async function approveScreens(home, projectId) {
  const cookie = await uiSession(home);
  const { screens } = await mcpCall(home, 'list_screens', { projectId });
  const out = [];
  for (const s of screens) {
    const row = { screenDbId: s.id, code: s.screenCode, from: s.status, steps: [] };
    let status = s.status;
    const step = async (action) => {
      const r = await callAction(home, 'transitionScreenStatus', { projectId, screenId: s.id }, [s.id, action, undefined, action === 'submit' ? true : undefined], { cookie });
      row.steps.push({ action, ok: r.success, error: r.success ? undefined : r.error });
      if (r.success) status = r.data.status;
      return r.success;
    };
    if (status === 'draft') await step('submit');
    if (status === 'review') await step('approve');
    row.to = status;
    out.push(row);
  }
  return out;
}

// The project as MCP reads it: overview, flows, every screen with its full spec, acceptance criteria
// and comments. Any failed read throws (a stopped or broken server is an infrastructure failure, never
// an empty project); call ensureStarted first, since the local server stops after 30 minutes idle.
// `call` is for tests.
export async function snapshotServer(home, projectId, { call = (name, args) => mcpCall(home, name, args) } = {}) {
  const projects = await call('list_projects');
  if (!(projects.projects ?? []).some((p) => p.id === projectId)) throw new Error(`project ${projectId} is not on the server (list_projects has ${(projects.projects ?? []).map((p) => p.id).join(', ') || 'none'})`);
  const overview = await call('get_project_overview', { projectId });
  const flows = await call('list_flows', { projectId });
  const list = await call('list_screens', { projectId });
  if (!Array.isArray(list.screens)) throw new Error('list_screens returned no screens array');
  const screens = [];
  for (const s of list.screens) {
    screens.push({
      ...s,
      spec: await call('get_screen_spec', { screenDbId: s.id }),
      acceptanceCriteria: await call('list_acceptance_criteria', { screenDbId: s.id }),
      comments: await call('list_node_comments', { screenDbId: s.id }),
    });
  }
  return { takenAt: new Date().toISOString(), projectId, projects, overview, flows, screens };
}

// The local server stops itself after 30 minutes without a request (a long agent turn with no spec
// call is enough): start it again (`canonspec start` is a no-op on a running server) and check it
// answers, before the harness reads or approves anything.
export async function ensureStarted(home, { env = process.env } = {}) {
  cli(home, ['start'], { env });
  await mcpCall(home, 'list_projects');
}

// A restorable copy of the whole server (canonspec backup) in dir.
export function backupTo(home, dir, { env = process.env } = {}) {
  mkdirSync(dir, { recursive: true });
  cli(home, ['backup', '--out', dir], { env });
}
