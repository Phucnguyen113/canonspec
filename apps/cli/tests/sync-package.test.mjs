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
const PACKAGE_FILES = new Set(['sync.mjs', 'mcp-http.mjs', 'excel.mjs', 'agent.mjs', 'checklist.mjs', 'skills-install.mjs']);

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
  for (const f of ['bin/canonspec-sync.mjs', 'lib/sync.mjs', 'lib/mcp-http.mjs', 'lib/excel.mjs', 'lib/agent.mjs', 'lib/checklist.mjs', 'lib/skills-install.mjs', 'skills/spec/SKILL.md', 'skills/setup/config.json', 'README.md', 'LICENSE']) {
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

test('the packed bin installs and removes the skills it ships', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cs-syncpkg-skills-'));
  try {
    const target = join(root, '.agents', 'skills');
    const written = await run(root, ['skills', 'install', '--agent', 'agents', '--dir', root]);
    assert.equal(written.status, 0, written.stderr);
    assert.ok(existsSync(join(target, 'spec', 'SKILL.md')));
    assert.ok(existsSync(join(target, 'setup', 'config.json')));
    const pkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
    assert.deepEqual(JSON.parse(readFileSync(join(target, 'spec', '.canonspec-skill'), 'utf8')), { version: pkg.version });
    const removed = await run(root, ['skills', 'remove', '--agent', 'agents', '--dir', root]);
    assert.equal(removed.status, 0, removed.stderr);
    assert.equal(existsSync(join(target, 'spec')), false);
    const bad = await run(root, ['skills', 'install']);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--agent is required\nUsage: canonspec skills install\|remove/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the packed bin has no agents-md: it falls through to sync and exits 2 with the usage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cs-syncpkg-agents-'));
  try {
    const r = await run(root, ['agents-md']);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /unknown argument agents-md/);
    assert.match(r.stderr, /Usage: canonspec-sync \[--check\] \[--json\]/);
    assert.doesNotMatch(r.stderr, /\n\s+at /);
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
    const quiet = await run(root, ['brief', '--quiet'], env);
    assert.equal(quiet.status, 1);
    assert.match(quiet.stderr, /unknown option --quiet for brief/);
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
