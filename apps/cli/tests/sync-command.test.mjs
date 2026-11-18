import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parseArgs, runSyncCommand } from '../lib/commands.mjs';
import { systemEnv } from '../lib/app-env.mjs';
import { startFakeMcp, runAsync } from './helpers/fake-mcp.mjs';

const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'canonspec.mjs');

function repo(config) {
  const root = mkdtempSync(join(tmpdir(), 'cs-synccmd-'));
  writeFileSync(join(root, '.canonspec.json'), JSON.stringify(config));
  return root;
}

const cli = (cwd, home, args, extraEnv = {}) =>
  runAsync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...systemEnv(), CANONSPEC_HOME: home, ...extraEnv },
    encoding: 'utf8',
  });

test('canonspec sync --check in a team repo: 1 when behind, 0 after sync', async () => {
  const server = await startFakeMcp();
  const home = mkdtempSync(join(tmpdir(), 'cs-synchome-'));
  const root = repo({ version: 1, server: server.url, projects: ['p1'] });
  try {
    const env = { SPEC_TOOL_KEY: 'secret-key' };
    const behind = await cli(root, home, ['sync', '--check'], env);
    assert.equal(behind.status, 1, behind.stderr);
    assert.match(behind.stdout, /added: \.canonspec\/spec\/README\.md/);
    assert.equal(existsSync(join(root, '.canonspec', 'spec')), false);

    const wrote = await cli(root, home, ['sync'], env);
    assert.equal(wrote.status, 0, wrote.stderr);
    assert.match(readFileSync(join(root, '.canonspec', 'spec', 'CART-01.md'), 'utf8'), /# CART-01/);

    const again = await cli(root, home, ['sync', '--check'], env);
    assert.equal(again.status, 0, again.stdout + again.stderr);
    assert.equal(server.requests.at(-1).auth, 'Bearer secret-key');
    assert.equal(server.requests.at(-1).body.params.name, 'export_spec_files');
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('canonspec sync exits 2 when it cannot compare (no key, no config)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cs-synchome-'));
  const noKey = repo({ version: 1, server: 'http://127.0.0.1:1', projects: ['p1'] });
  const noConfig = mkdtempSync(join(tmpdir(), 'cs-synccmd-'));
  try {
    const a = await cli(noKey, home, ['sync', '--check']);
    assert.equal(a.status, 2);
    assert.match(a.stdout, /set SPEC_TOOL_KEY/);
    const b = await cli(noConfig, home, ['sync']);
    assert.equal(b.status, 2);
    assert.match(b.stdout, /no \.canonspec\.json/);
  } finally {
    for (const d of [home, noKey, noConfig]) rmSync(d, { recursive: true, force: true });
  }
});

test('canonspec sync rejects stray arguments with usage, exit 1', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cs-synchome-'));
  try {
    const r = await cli(home, home, ['sync', 'extra']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Usage: canonspec/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('--check and --json are boolean flags', () => {
  assert.deepEqual(parseArgs(['--check', '--json']).flags, { check: true, json: true });
});

test('local-mode repo starts the local server and talks to it with its key', async () => {
  const server = await startFakeMcp();
  const root = repo({ version: 1, mode: 'local', projects: ['p1'] });
  const out = [];
  const seen = [];
  try {
    const code = await runSyncCommand({
      paths: { home: 'h' },
      flags: {},
      version: '9.9.9',
      cwd: root,
      env: {},
      ensure: async (paths, opts) => (seen.push(opts), { port: Number(new URL(server.url).port), key: 'local-key' }),
      print: (l) => out.push(l),
    });
    assert.equal(code, 0, out.join('\n'));
    assert.deepEqual(seen, [{ version: '9.9.9' }]);
    assert.equal(server.requests[0].url, '/api/mcp');
    assert.equal(server.requests[0].auth, 'Bearer local-key');
    assert.ok(existsSync(join(root, '.canonspec', 'spec', 'README.md')));
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('team-mode repo never starts the local server', async () => {
  const server = await startFakeMcp();
  const root = repo({ version: 1, server: server.url, keyEnv: 'MY_KEY', projects: ['p1'] });
  try {
    const code = await runSyncCommand({
      paths: {},
      flags: { check: true },
      version: '1',
      cwd: root,
      env: { MY_KEY: 'k2' },
      ensure: async () => assert.fail('ensure must not run'),
      print: () => {},
    });
    assert.equal(code, 1);
    assert.equal(server.requests[0].auth, 'Bearer k2');
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
