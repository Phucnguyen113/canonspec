// `canonspec tools | call | brief | checklist` through the real bin, against a fake team server
// over HTTP (tools/list + tools/call), plus the connection rule of repoConnect.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { repoConnect } from '../lib/commands.mjs';
import { homePaths } from '../lib/paths.mjs';
import { systemEnv } from '../lib/app-env.mjs';
import { runAsync } from './helpers/fake-mcp.mjs';

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'canonspec.mjs');
const dirs = [];
const tmp = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

const TOOLS = [
  { name: 'get_project_brief', title: 'Project state in a few lines', inputSchema: { type: 'object', properties: { projectId: { type: 'string' } }, required: ['projectId'] } },
  { name: 'list_projects', title: 'List projects', inputSchema: { type: 'object', properties: {} } },
  { name: 'checklist_export', title: 'Write a checklist', inputSchema: { type: 'object', properties: { projectId: { type: 'string' }, profile: { type: 'object' } } } },
];

let server;
let url;
const requests = [];
before(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push({ auth: req.headers.authorization, body });
      const send = (result) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
      };
      if (body.method === 'tools/list') {
        // Two pages, to exercise the cursor.
        return body.params?.cursor ? send({ tools: TOOLS.slice(2) }) : send({ tools: TOOLS.slice(0, 2), nextCursor: 'page-2' });
      }
      const { name, arguments: args } = body.params;
      if (name === 'list_projects') return send({ content: [{ type: 'text', text: '1 project' }], structuredContent: { projects: [{ id: 'p1', name: 'Shop' }] } });
      if (name === 'get_project_brief') {
        if (args.projectId !== 'p1') return send({ isError: true, content: [{ type: 'text', text: 'unknown project id' }] });
        return send({ content: [{ type: 'text', text: '2 open questions' }], structuredContent: { openQuestions: 2, lines: ['2 open questions'] } });
      }
      if (name === 'checklist_export') {
        return send({ content: [{ type: 'text', text: '1 sheet, 2 rows' }], structuredContent: { fileName: 'c.xlsx', sheets: 1, rows: 2, warnings: [], base64: Buffer.from('PK-xlsx').toString('base64') } });
      }
      return send({ isError: true, content: [{ type: 'text', text: `no tool ${name}` }] });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await new Promise((resolve) => (server.close(resolve), server.closeAllConnections()));
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function teamRepo(projects = ['p1']) {
  const root = tmp('cs-agentcmd-');
  writeFileSync(join(root, '.canonspec.json'), JSON.stringify({ version: 1, server: url, projects }));
  return root;
}
const cli = (cwd, args, { home = tmp('cs-agenthome-'), env = { SPEC_TOOL_KEY: 'secret-key' } } = {}) =>
  runAsync(process.execPath, [bin, ...args], { cwd, env: { ...systemEnv(), CANONSPEC_HOME: home, ...env }, encoding: 'utf8' });

test('tools lists every page sorted; tools <name> describes one', async () => {
  const root = teamRepo();
  const list = await cli(root, ['tools']);
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stdout, 'checklist_export — Write a checklist\nget_project_brief — Project state in a few lines\nlist_projects — List projects\n');
  const one = await cli(root, ['tools', 'get_project_brief']);
  assert.equal(one.status, 0, one.stderr);
  assert.match(one.stdout, /projectId: string, required/);
  const unknown = await cli(root, ['tools', 'get_project_brif']);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /did you mean get_project_brief/);
});

test('call fills projectId, sends the key, prints the text; --json the structured result', async () => {
  const root = teamRepo();
  const r = await cli(root, ['call', 'get_project_brief']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '2 open questions\n');
  const sent = requests.at(-1);
  assert.equal(sent.auth, 'Bearer secret-key');
  assert.deepEqual(sent.body.params, { name: 'get_project_brief', arguments: { projectId: 'p1' } });
  const js = await cli(root, ['call', 'get_project_brief', '{}', '--json']);
  assert.deepEqual(JSON.parse(js.stdout), { openQuestions: 2, lines: ['2 open questions'] });
});

test('call reads the arguments from stdin and reports a tool error with exit 2', async () => {
  const root = teamRepo();
  const child = await new Promise((resolve) => {
    const p = spawn(process.execPath, [bin, 'call', 'get_project_brief', '-'], { cwd: root, env: { ...systemEnv(), CANONSPEC_HOME: tmp('cs-agenthome-'), SPEC_TOOL_KEY: 'k' } });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (c) => (stdout += c));
    p.stderr.on('data', (c) => (stderr += c));
    p.on('close', (status) => resolve({ status, stdout, stderr }));
    p.stdin.end('{"projectId":"nope"}');
  });
  assert.equal(child.status, 2);
  assert.equal(child.stdout, '');
  assert.match(child.stderr, /canonspec call: unknown project id/);
});

test('call --out writes the result and prints one line', async () => {
  const root = teamRepo();
  const r = await cli(root, ['call', 'list_projects', '--json', '--out', 'projects.json']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Wrote .*projects\.json \(\d+ bytes\)\n$/);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'projects.json'), 'utf8')), { projects: [{ id: 'p1', name: 'Shop' }] });
});

test('brief prints the project under its name; a failing project exits 2', async () => {
  const ok = await cli(teamRepo(), ['brief']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, 'Canonspec project Shop (p1):\n  2 open questions\n');
  const two = await cli(teamRepo(['p1', 'p2']), ['brief']);
  assert.equal(two.status, 2);
  assert.match(two.stderr, /project p2: unknown project id/);
});

test('brief --quiet: silent and exit 0 with no config, no key, an unreachable server, or a local server not running', async () => {
  const noConfig = tmp('cs-agentcmd-none-');
  const unreachable = tmp('cs-agentcmd-down-');
  writeFileSync(join(unreachable, '.canonspec.json'), JSON.stringify({ version: 1, server: 'http://127.0.0.1:1', projects: ['p1'] }));
  const localRepo = tmp('cs-agentcmd-local-');
  writeFileSync(join(localRepo, '.canonspec.json'), JSON.stringify({ version: 1, mode: 'local', projects: ['p1'] }));
  const home = tmp('cs-agenthome-');
  for (const [cwd, env] of [[noConfig, {}], [teamRepo(), {}], [unreachable, { SPEC_TOOL_KEY: 'k' }], [localRepo, {}]]) {
    const started = Date.now();
    const r = await cli(cwd, ['brief', '--quiet'], { home, env });
    assert.equal(r.status, 0, `${cwd}: ${r.stderr}`);
    assert.equal(r.stdout, '', cwd);
    assert.equal(r.stderr, '', cwd);
    assert.ok(Date.now() - started < 10_000, `${cwd} took ${Date.now() - started} ms`);
  }
  // The local repository did not start a server.
  assert.equal(existsSync(homePaths(home).stateFile), false);
  assert.equal(existsSync(homePaths(home).lockFile), false);
});

test('brief --quiet prints the brief when the server answers', async () => {
  const r = await cli(teamRepo(), ['brief', '--quiet']);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'Canonspec project Shop (p1):\n  2 open questions\n');
});

test('checklist export writes the returned workbook', async () => {
  const root = teamRepo();
  writeFileSync(join(root, 'p.json'), JSON.stringify({ name: 'p' }));
  const r = await cli(root, ['checklist', 'export', '--profile', 'p.json', '--from-ac', '--out', 'c.xlsx']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(root, 'c.xlsx'), 'utf8'), 'PK-xlsx');
  assert.match(r.stdout, /1 sheet, 2 rows\nWrote .*c\.xlsx \(7 bytes\)\n/);
  assert.deepEqual(requests.at(-1).body.params.arguments.fromAc, {});
  const usage = await cli(root, ['checklist', 'export', '--profile', 'p.json', '--out', 'c.xlsx']);
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /needs either --rows/);
});

test('repoConnect: a team config uses the key; start: false never starts a local server', async () => {
  const paths = homePaths(tmp('cs-agenthome-'));
  let ensured = 0;
  const connect = repoConnect({
    paths,
    version: '0.0.0',
    env: { MY_KEY: 'k1' },
    ensure: async () => (ensured++, { port: 4321, key: 'local-key' }),
    status: async () => ({ running: false }),
  });
  assert.deepEqual(await connect({ server: 'https://spec.example.com/', keyEnv: 'MY_KEY', projects: ['p'] }), {
    endpoint: 'https://spec.example.com/api/mcp',
    key: 'k1',
    keyEnv: 'MY_KEY',
  });
  await assert.rejects(connect({ mode: 'local', projects: ['p'] }, { start: false }), /not running/);
  assert.equal(ensured, 0);
  assert.deepEqual(await connect({ mode: 'local', projects: ['p'] }), { endpoint: 'http://127.0.0.1:4321/api/mcp', key: 'local-key' });
  assert.deepEqual(await connect(null), { endpoint: 'http://127.0.0.1:4321/api/mcp', key: 'local-key' });
  assert.equal(ensured, 2);
});
