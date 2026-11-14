import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'screen-spec.mjs');
const built = existsSync(join(here, '..', 'dist', 'build.json'));
const skipBuilt = built ? false : 'apps/cli/dist/build.json is missing; run "pnpm --filter screen-spec build"';

const home = mkdtempSync(join(tmpdir(), 'ss-cmd-'));
const env = { PATH: process.env.PATH, HOME: process.env.HOME, SCREEN_SPEC_HOME: home, SCREEN_SPEC_SKIP_BROWSER: '1' };
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { env, encoding: 'utf8', timeout: 170_000 });
const json = (result) => {
  assert.equal(result.status, 0, `exit ${result.status}: ${result.stderr}`);
  return JSON.parse(result.stdout);
};

after(() => {
  run('stop');
  rmSync(home, { recursive: true, force: true });
});

test('unknown command prints usage and exits 1', () => {
  const r = run('frobnicate');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage: screen-spec/);
});

test('version prints the package version', () => {
  const r = run('version');
  assert.equal(r.status, 0);
  assert.match(r.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test('status --json reports not running before any start', () => {
  assert.equal(json(run('status', '--json')).running, false);
});

test('init --json prints url and version and is idempotent', { skip: skipBuilt }, () => {
  const first = json(run('init', '--json'));
  assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.match(first.version, /^\d+\.\d+\.\d+/);
  const second = json(run('init', '--json'));
  assert.deepEqual(second, first);
});

test('project create then project list returns it', { skip: skipBuilt }, () => {
  const created = json(run('project', 'create', 'Cmd Test', '--json'));
  assert.equal(created.name, 'Cmd Test');
  assert.ok(created.id);
  const listed = json(run('project', 'list', '--json'));
  assert.ok(listed.projects.some((p) => p.id === created.id && p.name === 'Cmd Test'));
});

test('status --json reports running after init and not running after stop', { skip: skipBuilt }, () => {
  const up = json(run('status', '--json'));
  assert.equal(up.running, true);
  assert.ok(up.port);
  run('stop');
  assert.equal(json(run('status', '--json')).running, false);
});
