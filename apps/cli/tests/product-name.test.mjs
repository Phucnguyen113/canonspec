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
  assert.doesNotMatch(stderr, /screen-spec|Screen-spec|\bsspec\b/);
});

test('nothing under apps/ reads a SCREEN_SPEC_ variable any more', () => {
  const out = spawnSync('git', ['grep', '-n', 'SCREEN_SPEC_', '--', 'apps', ':!*.jsonl'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(out.stdout, '');
});
