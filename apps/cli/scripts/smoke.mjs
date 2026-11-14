#!/usr/bin/env node
// Packed smoke test: installs the tarball the way a user would and drives the real bridge.
// Usage: node scripts/smoke.mjs <path-to-screen-spec-x.y.z.tgz>
// Needs no repo checkout. Exits 0 only when every step passed.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tarball = process.argv[2] && resolve(process.argv[2]);
if (!tarball) {
  console.error('usage: node smoke.mjs <tarball>');
  process.exit(2);
}

const root = mkdtempSync(join(tmpdir(), 'screen-spec-smoke-'));
const runtime = join(root, 'runtime');
const bin = join(runtime, 'node_modules', '.bin', 'screen-spec');
const env = { ...process.env, SCREEN_SPEC_HOME: join(root, 'home'), SCREEN_SPEC_SKIP_BROWSER: '1' };
const MCP_TIMEOUT_MS = 120_000; // cold start: Postgres initdb ~5 s, Next ~2 s, slower on CI runners

function pass(step) {
  console.log(`PASS ${step}`);
}

function run(args, label) {
  const r = spawnSync(bin, args, { env, encoding: 'utf8', timeout: 180_000 });
  if (r.status !== 0) throw new Error(`${label} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  return r.stdout;
}

// Spawns `screen-spec mcp`, sends each request (one JSON line), and resolves to a map id -> response.
function mcpSession(messages) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, ['mcp'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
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

function expect(cond, message) {
  if (!cond) throw new Error(message);
}

let ok = false;
try {
  console.log(`tarball: ${tarball}\nscratch: ${root}`);

  const install = spawnSync('npm', ['install', '--prefix', runtime, tarball, '--no-audit', '--no-fund'], {
    encoding: 'utf8',
    timeout: 600_000,
  });
  expect(install.status === 0, `npm install failed\n${install.stdout}\n${install.stderr}`);
  pass('1 npm install --prefix');

  const initOut = JSON.parse(run(['init', '--json'], 'init --json'));
  expect(initOut && typeof initOut === 'object', 'init --json did not print an object');
  pass('2 init --json');

  const first = await mcpSession([
    ...init,
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    call(3, 'create_project', { name: 'Smoke' }),
    call(4, 'list_projects'),
  ]);
  const names = (first.get(2).result?.tools ?? []).map((t) => t.name);
  expect(names.includes('list_projects'), `tools/list lacks list_projects: ${names}`);
  expect(!first.get(3).error && !first.get(3).result?.isError, `create_project failed: ${JSON.stringify(first.get(3))}`);
  expect(toolText(first.get(4)).includes('Smoke'), `list_projects lacks Smoke: ${toolText(first.get(4))}`);
  pass('3 mcp: initialize, tools/list, create_project, list_projects');

  run(['stop'], 'stop');
  const second = await mcpSession([...init, call(2, 'list_projects')]);
  expect(toolText(second.get(2)).includes('Smoke'), `Smoke lost after cold start: ${toolText(second.get(2))}`);
  pass('4 stop, cold start via mcp, Smoke still listed');

  run(['stop'], 'final stop');
  pass('5 stop');
  ok = true;
} catch (e) {
  console.error(`FAIL ${e.message}`);
} finally {
  spawnSync(bin, ['stop'], { env, timeout: 60_000 });
  if (ok) rmSync(root, { recursive: true, force: true });
  else console.error(`kept ${root} for inspection`);
}
process.exit(ok ? 0 : 1);
