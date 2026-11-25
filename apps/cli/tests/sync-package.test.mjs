import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { npmCommand } from '../lib/npm.mjs';
import { systemEnv } from '../lib/app-env.mjs';
import { startFakeMcp, runAsync } from './helpers/fake-mcp.mjs';

const cli = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_FILES = new Set(['sync.mjs', 'mcp-http.mjs', 'agents-md.mjs', 'excel.mjs', 'agent.mjs', 'checklist.mjs']);

test('sync.mjs and mcp-http.mjs import only node: built-ins and each other', () => {
  for (const file of PACKAGE_FILES) {
    const source = readFileSync(join(cli, 'lib', file), 'utf8');
    const specs = [...source.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+'([^']+)'/gm)].map((m) => m[1]);
    specs.push(...[...source.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)].map((m) => m[1]));
    for (const spec of specs) {
      const ok = spec.startsWith('node:') || (spec.startsWith('./') && PACKAGE_FILES.has(spec.slice(2)));
      assert.ok(ok, `${file} imports ${spec}`);
    }
  }
});

let tmp;
let installed;
before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'cs-syncpkg-'));
  const packed = await runAsync(process.execPath, [join(cli, 'scripts', 'pack-sync.mjs'), join(tmp, 'out')], { encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const tgz = packed.stdout.trim().split(/\r?\n/).at(-1);
  assert.ok(existsSync(tgz), `no tarball at ${tgz}`);
  const { command, args } = npmCommand();
  const install = await runAsync(command, [...args, 'install', '--prefix', join(tmp, 'prefix'), '--no-audit', '--no-fund', tgz], { encoding: 'utf8' });
  assert.equal(install.status, 0, install.stderr);
  installed = join(tmp, 'prefix', 'node_modules', 'canonspec-sync');
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const bin = () => join(installed, 'bin', 'canonspec-sync.mjs');
const run = (cwd, args = [], env = {}) =>
  runAsync(process.execPath, [bin(), ...args], { cwd, env: { ...systemEnv(), ...env }, encoding: 'utf8' });

function repo(config) {
  const root = mkdtempSync(join(tmpdir(), 'cs-syncpkg-repo-'));
  writeFileSync(join(root, '.canonspec.json'), JSON.stringify(config));
  return root;
}

test('the package carries the right files and version', () => {
  const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  assert.equal(pkg.name, 'canonspec-sync');
  assert.equal(pkg.version, JSON.parse(readFileSync(join(cli, 'package.json'), 'utf8')).version);
  assert.equal(pkg.dependencies, undefined);
  for (const f of ['bin/canonspec-sync.mjs', 'lib/sync.mjs', 'lib/mcp-http.mjs', 'lib/agents-md.mjs', 'lib/excel.mjs', 'lib/agent.mjs', 'lib/checklist.mjs', 'README.md', 'LICENSE']) {
    assert.ok(existsSync(join(installed, f)), f);
  }
  assert.equal(existsSync(join(installed, 'lib', 'commands.mjs')), false);
});

test('a local-mode repo exits 2 and points to canonspec sync', async () => {
  const root = repo({ version: 1, mode: 'local', projects: ['p1'] });
  try {
    const r = await run(root);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stdout, /local mode; run canonspec sync instead/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a team repo is written, and --check agrees', async () => {
  const server = await startFakeMcp();
  const root = repo({ version: 1, server: server.url, projects: ['p1'] });
  try {
    const env = { SPEC_TOOL_KEY: 'k' };
    assert.equal((await run(root, ['--check'], env)).status, 1);
    const wrote = await run(root, [], env);
    assert.equal(wrote.status, 0, wrote.stdout + wrote.stderr);
    assert.match(readFileSync(join(root, '.canonspec', 'spec', 'README.md'), 'utf8'), /# Demo/);
    assert.equal((await run(root, ['--check', '--json'], env)).status, 0);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unknown argument exits 2', async () => {
  const r = await run(tmp, ['--frobnicate']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown argument/);
});

test('the packed bin writes the block', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cs-syncpkg-agents-'));
  try {
    mkdirSync(join(root, '.git'));
    const wrote = await run(root, ['agents-md']);
    assert.equal(wrote.status, 0, wrote.stderr);
    assert.match(wrote.stdout, /created: CLAUDE\.md/);
    assert.match(wrote.stdout, /created: AGENTS\.md/);
    assert.equal((await run(root, ['agents-md', '--check'])).status, 0);
    const bad = await run(root, ['agents-md', '--bogus']);
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /Usage: canonspec-sync agents-md/);
    const sync = await run(root, ['--bogus']);
    assert.equal(sync.status, 2);
    assert.match(sync.stderr, /Usage: canonspec-sync \[--check\] \[--json\]/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the packed bin runs tools, call and brief against the team server', async () => {
  const tools = [
    { name: 'list_projects', inputSchema: { type: 'object', properties: {} } },
    { name: 'get_project_brief', inputSchema: { type: 'object', properties: { projectId: { type: 'string' } } } },
  ];
  const server = await startFakeMcp({ projects: [{ id: 'p1', name: 'Demo' }], lines: ['1 open question'] }, { tools });
  const root = repo({ version: 1, server: server.url, projects: ['p1'] });
  const local = repo({ version: 1, mode: 'local', projects: ['p1'] });
  try {
    const env = { SPEC_TOOL_KEY: 'k' };
    const listed = await run(root, ['tools'], env);
    assert.equal(listed.status, 0, listed.stderr);
    assert.equal(listed.stdout, 'get_project_brief\nlist_projects\n');
    const call = await run(root, ['call', 'list_projects', '--json'], env);
    assert.equal(call.status, 0, call.stderr);
    assert.deepEqual(JSON.parse(call.stdout).projects, [{ id: 'p1', name: 'Demo' }]);
    const brief = await run(root, ['brief'], env);
    assert.equal(brief.status, 0, brief.stderr);
    assert.equal(brief.stdout, 'Canonspec project Demo (p1):\n  1 open question\n');
    const quiet = await run(local, ['brief', '--quiet']);
    assert.deepEqual([quiet.status, quiet.stdout, quiet.stderr], [0, '', '']);
    const usage = await run(root, ['checklist', 'frob'], env);
    assert.equal(usage.status, 1);
    assert.match(usage.stderr, /unknown checklist command frob/);
    const notLocal = await run(local, ['tools']);
    assert.equal(notLocal.status, 2);
    assert.match(notLocal.stderr, /local mode; run canonspec tools instead/);
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(local, { recursive: true, force: true });
  }
});
