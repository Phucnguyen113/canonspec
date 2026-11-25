// Plugin arms in the eval runner: several plugin dirs per session, the exact-set isolation check,
// and the benchmark arms (fork from a commit, add-on beside pinned superpowers). No model calls.
import { PLUGINS } from '../lib/layout.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeArgs, checkIsolation, resolveKit } from '../evals/run.mjs';
import { buildArms, buildForkArm, fetchSuperpowers, writeArmsFile } from '../evals/benchmark/arms.mjs';

const base = { prompt: 'hi', model: 'haiku', mcpConfig: '/tmp/mcp.json', sessionId: 'sid' };
const init = (sources) => ({ type: 'system', subtype: 'init', plugins: sources.map((source) => ({ name: source.split('@')[0], source })) });

test('claudeArgs emits one --plugin-dir per plugin dir', () => {
  const args = claudeArgs({ ...base, pluginDirs: ['/a/superpowers', '/b/dist'] });
  const dirs = args.flatMap((a, i) => (a === '--plugin-dir' ? [args[i + 1]] : []));
  assert.deepEqual(dirs, ['/a/superpowers', '/b/dist']);
});

test('isolation passes only for the exact expected plugin set', () => {
  const expect = ['superpowers@inline', 'canonspec-kit@inline'];
  const ok = checkIsolation(init(['superpowers@inline', 'canonspec-kit@inline', 'cc-plugin-x@builtin']), expect);
  assert.equal(ok.type, 'isolated');
  assert.equal(ok.pass, true, ok.detail);
  const extra = checkIsolation(init(['superpowers@inline', 'canonspec-kit@inline', 'cc-plugin-x@builtin', 'superpowers@claude-plugins-official']), expect);
  assert.equal(extra.pass, false);
  assert.match(extra.detail, /superpowers@claude-plugins-official/);
  const missing = checkIsolation(init(['canonspec-kit@inline']), expect);
  assert.equal(missing.pass, false);
  assert.match(missing.detail, /superpowers@inline/);
  assert.equal(checkIsolation(undefined, expect).pass, false);
});

test('distDir is shorthand for the dist\'s plugins, expected as <name>@inline', () => {
  const dist = mkdtempSync(join(tmpdir(), 'cs-arms-dist-'));
  assert.deepEqual(resolveKit({ distDir: dist }), {
    pluginDirs: [join(dist, 'plugins', 'canonspec'), join(dist, 'plugins', 'canonspec-dev')],
    expectPlugins: ['canonspec@inline', 'canonspec-dev@inline'],
  });
  assert.deepEqual(resolveKit({ distDir: dist, devPlugin: false }), { pluginDirs: [join(dist, 'plugins', 'canonspec')], expectPlugins: ['canonspec@inline'] });
  const kit = { pluginDirs: ['/x', '/y'], expectPlugins: ['superpowers@inline', 'canonspec@inline'] };
  assert.equal(resolveKit({ kit, distDir: dist }), kit);
  assert.throws(() => resolveKit({}), /kit or distDir/);
  // A malformed arm must not fall back to the weaker legacy isolation rule.
  assert.throws(() => resolveKit({ kit: { pluginDirs: ['/x'] } }), /pluginDirs and expectPlugins/);
  assert.throws(() => resolveKit({ kit: { expectPlugins: ['canonspec-kit@inline'] } }), /pluginDirs and expectPlugins/);
  assert.throws(() => resolveKit({ kit: { pluginDirs: '/x', expectPlugins: [] }, distDir: dist }), /pluginDirs and expectPlugins/);
});

test('writeArmsFile writes the arms as JSON', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'cs-arms-file-')), 'sub', 'arms.json');
  const arms = { fork: { pluginDirs: ['/f/dist'], expectPlugins: ['canonspec-agent@inline'] } };
  writeArmsFile(arms, file);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), arms);
});

// A local repository stands in for upstream superpowers (no network): a plugin manifest at the tag.
function fakeSuperpowersRepo(tag) {
  const repo = mkdtempSync(join(tmpdir(), 'cs-arms-sp-'));
  const g = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo });
  g('init', '-q', '-b', 'main');
  mkdirSync(join(repo, '.claude-plugin'));
  writeFileSync(join(repo, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'superpowers' }));
  g('add', '-A'); g('commit', '-q', '-m', 'one'); g('tag', tag);
  return `file://${repo}`;
}

test('buildArms: A and AB are the add-on dist (without / with the reminder) beside superpowers', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cs-arms-root-')));
  const arms = await buildArms(root, { arms: ['A', 'AB'], superpowersTag: 'v7.0.2', superpowersRepo: fakeSuperpowersRepo('v7.0.2') });
  assert.deepEqual(Object.keys(arms), ['A', 'AB']);
  const sp = join(root, 'cache', 'superpowers-v7.0.2');
  for (const arm of ['A', 'AB']) {
    const { armHash, kitCommit, ...kit } = arms[arm];
    assert.deepEqual(kit, { pluginDirs: [sp, join(root, arm, 'plugins/canonspec'), join(root, arm, 'plugins/canonspec-dev')], expectPlugins: ['superpowers@inline', 'canonspec@inline', 'canonspec-dev@inline'] });
    assert.match(armHash, /^[0-9a-f]{16}$/);
    assert.match(kitCommit, /^[0-9a-f]{7,}(\+dirty)?$/);
    assert.equal(JSON.parse(readFileSync(join(root, arm, 'plugins/canonspec-dev/.claude-plugin/plugin.json'), 'utf8')).name, 'canonspec-dev');
  }
  const hooks = (arm) => JSON.parse(readFileSync(join(root, arm, 'plugins/canonspec-dev/hooks/hooks.json'), 'utf8')).hooks;
  assert.equal(hooks('A').PostToolUse, undefined);
  assert.equal(hooks('AB').PostToolUse[0].matcher, 'Skill');
  assert.notEqual(arms.A.armHash, arms.AB.armHash, 'the reminder hook changes the arm hash');
  // Every batch rebuilds the arms: the same sources must hash the same, or report would refuse.
  const again = await buildArms(realpathSync(mkdtempSync(join(tmpdir(), 'cs-arms-root-'))), { arms: ['A'], superpowersTag: 'v7.0.2', superpowersRepo: fakeSuperpowersRepo('v7.0.2') });
  assert.equal(again.A.armHash, arms.A.armHash);
});

test('buildArms: the noqa control arm is arm A without the QA skills or their routing rows', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cs-arms-root-')));
  const arms = await buildArms(root, { arms: ['A', 'noqa'], superpowersTag: 'v7.0.2', superpowersRepo: fakeSuperpowersRepo('v7.0.2') });
  const { armHash, kitCommit, ...kit } = arms.noqa;
  assert.deepEqual(kit, { pluginDirs: [join(root, 'cache', 'superpowers-v7.0.2'), join(root, 'noqa/plugins/canonspec'), join(root, 'noqa/plugins/canonspec-dev')], expectPlugins: ['superpowers@inline', 'canonspec@inline', 'canonspec-dev@inline'] });
  assert.notEqual(armHash, arms.A.armHash);
  for (const skill of ['test-cases', 'test-run', 'test-results']) {
    assert.ok(existsSync(join(root, 'A', 'plugins/canonspec/skills', skill, 'SKILL.md')), `A has ${skill}`);
    assert.ok(!existsSync(join(root, 'noqa', 'plugins/canonspec/skills', skill)), `noqa has no ${skill}`);
  }
  assert.ok(existsSync(join(root, 'noqa', 'plugins/canonspec/skills', 'spec', 'SKILL.md')));
  const read = (arm, rel) => readFileSync(join(root, arm, rel), 'utf8');
  // The QA routing rows are core routing (plugins/canonspec/hooks); spec-audit's is dev routing.
  const addendum = (arm) => read(arm, 'plugins/canonspec/hooks/addendum-1.md') + read(arm, 'plugins/canonspec-dev/hooks/addendum-1.md') + read(arm, '.opencode/plugins/addendum.generated.js');
  assert.match(read('A', 'plugins/canonspec/hooks/addendum-1.md'), /canonspec:test-run/);
  assert.doesNotMatch(addendum('noqa'), /canonspec:test-/);
  assert.match(addendum('noqa'), /canonspec-dev:spec-audit/);
  assert.equal(JSON.parse(readFileSync(join(root, 'noqa', 'plugins/canonspec-dev/hooks/hooks.json'), 'utf8')).hooks.PostToolUse, undefined);
});

test('buildArms: the standalone arm S is the canonspec plugin alone, without superpowers', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cs-arms-root-')));
  // No superpowers repository is reachable here: the S arm must not need one.
  const arms = await buildArms(root, { arms: ['S'], superpowersTag: 'v7.0.2', superpowersRepo: join(root, 'no-such-repo') });
  const { armHash, kitCommit, ...kit } = arms.S;
  assert.deepEqual(kit, { pluginDirs: [join(root, 'S/plugins/canonspec')], expectPlugins: ['canonspec@inline'] });
  assert.ok(!existsSync(join(root, 'cache')), 'no superpowers clone');
  assert.ok(!existsSync(join(root, 'S/plugins/canonspec-dev')));
  for (const skill of PLUGINS.canonspec) assert.ok(existsSync(join(root, 'S/plugins/canonspec/skills', skill, 'SKILL.md')), skill);
  assert.ok(existsSync(join(root, 'S/plugins/canonspec/hooks/session-brief.mjs')));
});

test('buildArms refuses unknown arms', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cs-arms-root-'));
  await assert.rejects(buildArms(root, { arms: ['nope'] }), /unknown arm/);
});

test('fetchSuperpowers clones the tag shallowly and reuses the clone', async () => {
  // A local repository stands in for upstream: no network.
  const repo = mkdtempSync(join(tmpdir(), 'cs-arms-sp-'));
  const g = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: repo });
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'v.txt'), '1');
  g('add', '-A'); g('commit', '-q', '-m', 'one'); g('tag', 'v1');
  writeFileSync(join(repo, 'v.txt'), '2');
  g('commit', '-qam', 'two');
  const cache = mkdtempSync(join(tmpdir(), 'cs-arms-cache-'));
  const dir = await fetchSuperpowers('v1', cache, { repo: `file://${repo}` });
  assert.equal(dir, join(cache, 'superpowers-v1'));
  assert.equal(readFileSync(join(dir, 'v.txt'), 'utf8'), '1');
  writeFileSync(join(dir, '.git', 'marker'), 'kept');
  assert.equal(await fetchSuperpowers('v1', cache, { repo: `file://${repo}` }), dir);
  assert.ok(existsSync(join(dir, '.git', 'marker')), 'a clean checkout is reused, not cloned again');
});

// CI checks out one commit (shallow), so the fork's commit is not there to archive.
const hasForkCommit = (() => {
  try { execFileSync('git', ['cat-file', '-e', '0914ea7^{commit}'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

test('buildForkArm builds canonspec-agent from 0914ea7', { skip: hasForkCommit ? false : 'commit 0914ea7 is not in this checkout (shallow clone)' }, async () => {
  const out = realpathSync(mkdtempSync(join(tmpdir(), 'cs-arms-fork-')));
  const arm = await buildForkArm('0914ea7', out);
  assert.deepEqual(arm, { pluginDirs: [join(out, 'dist')], expectPlugins: ['canonspec-agent@inline'] });
  assert.equal(JSON.parse(readFileSync(join(out, 'dist', '.claude-plugin', 'plugin.json'), 'utf8')).name, 'canonspec-agent');
  assert.ok(readFileSync(join(out, 'dist', 'skills', 'brainstorming', 'SKILL.md'), 'utf8').includes('canonspec:begin'));
});
