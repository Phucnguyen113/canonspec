import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { canonspecHome } from '../lib/paths.mjs';

const bin = fileURLToPath(new URL('../bin/canonspec.mjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

test('the data home is ~/.canonspec unless CANONSPEC_HOME says otherwise', () => {
  assert.equal(canonspecHome({}), join(homedir(), '.canonspec'));
  assert.equal(canonspecHome({ CANONSPEC_HOME: '/srv/spec' }), '/srv/spec');
});

test('the usage text calls the command canonspec', () => {
  const { stderr } = spawnSync(process.execPath, [bin, '--help'], { encoding: 'utf8' });
  assert.match(stderr, /Usage: canonspec <command>/);
  // The old names are spelled from parts so the repo-wide guard (apps/web product-name.test.ts) stays quiet.
  const oldNames = new RegExp(`[sS]creen-spec|\\b${'s'}spec\\b`);
  assert.doesNotMatch(stderr, oldNames);
});

test('nothing under apps/ reads an env var with the old product prefix', () => {
  const oldPrefix = ['SCREEN', 'SPEC', ''].join('_');
  const out = spawnSync('git', ['grep', '-n', oldPrefix, '--', 'apps', ':!*.jsonl'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(out.stdout, '');
});
