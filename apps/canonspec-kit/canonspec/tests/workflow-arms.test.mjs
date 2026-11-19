// Workflow benchmark arms: bare / sp / kit. A local repository stands in for superpowers (no network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkIsolation } from '../evals/run.mjs';
import { buildArms, hashArm } from '../evals/benchmark/arms.mjs';
import { buildWorkflowArms, WORKFLOW_ARMS } from '../evals/workflow/arms.mjs';

const TAG = 'v7.0.2';
function fakeSuperpowersRepo(tag) {
  const repo = mkdtempSync(join(tmpdir(), 'cs-wf-sp-'));
  const g = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo });
  g('init', '-q', '-b', 'main');
  mkdirSync(join(repo, '.claude-plugin'));
  writeFileSync(join(repo, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'superpowers' }));
  g('add', '-A'); g('commit', '-q', '-m', 'one'); g('tag', tag);
  return `file://${repo}`;
}
const initWith = (sources) => ({ type: 'system', subtype: 'init', plugins: sources.map((source) => ({ name: source.split('@')[0], source })) });
const opts = () => ({ superpowersTag: TAG, superpowersRepo: fakeSuperpowersRepo(TAG) });
const newRoot = () => realpathSync(mkdtempSync(join(tmpdir(), 'cs-wf-root-')));

test('WORKFLOW_ARMS lists bare, sp, kit', () => {
  assert.deepEqual(WORKFLOW_ARMS, ['bare', 'sp', 'kit']);
});

test('bare loads nothing, sp loads only superpowers, kit equals benchmark arm A', async () => {
  const root = newRoot();
  const o = opts();
  const arms = await buildWorkflowArms(root, o);
  assert.deepEqual(Object.keys(arms), ['bare', 'sp', 'kit']);
  assert.deepEqual(arms.bare, { pluginDirs: [], expectPlugins: [], armHash: null, kitCommit: null });
  const sp = join(root, 'cache', `superpowers-${TAG}`);
  assert.deepEqual(arms.sp.pluginDirs, [sp]);
  assert.deepEqual(arms.sp.expectPlugins, ['superpowers@inline']);
  assert.equal(arms.sp.armHash, hashArm([sp]));
  assert.equal(arms.sp.kitCommit, null);
  // Same root: kit is arm A itself, so its dirs (and hash) are identical.
  const { A } = await buildArms(root, { arms: ['A'], ...o });
  assert.deepEqual(arms.kit.pluginDirs, A.pluginDirs);
  assert.deepEqual(arms.kit.expectPlugins, A.expectPlugins);
  assert.equal(arms.kit.armHash, A.armHash);
  assert.match(arms.kit.armHash, /^[0-9a-f]{16}$/);
  assert.match(arms.kit.kitCommit, /^[0-9a-f]{7,}(\+dirty)?$/);
});

test('buildWorkflowArms builds only the requested arms and refuses unknown ones', async () => {
  assert.deepEqual(Object.keys(await buildWorkflowArms(newRoot(), { arms: ['bare'] })), ['bare']);
  await assert.rejects(buildWorkflowArms(newRoot(), { arms: ['A'] }), /unknown arm/);
});

test('isolation: bare passes with no plugins and fails when superpowers leaks in', () => {
  assert.equal(checkIsolation(initWith([]), []).pass, true);
  assert.equal(checkIsolation(initWith(['superpowers@inline']), []).pass, false);
});
