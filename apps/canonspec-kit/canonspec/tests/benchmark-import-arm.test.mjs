// benchmark/run.mjs import-arm: reuse an unchanged arm's rows and verdicts under a new label while the
// changed arms are re-measured. Synthetic files only: no model call, no arm build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importArm, suiteFiles, SUITES } from '../evals/benchmark/run.mjs';

const jsonl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// A benchmark tree in a temp dir: core files at <root>/benchmark, experiments at <root>/experiments/<suite>.
function tree() {
  const root = mkdtempSync(join(tmpdir(), 'cs-import-arm-'));
  const coreDir = join(root, 'benchmark');
  const expRoot = join(root, 'experiments');
  mkdirSync(coreDir, { recursive: true });
  for (const s of Object.keys(SUITES)) if (s !== 'core') mkdirSync(join(expRoot, s), { recursive: true });
  const files = (suite, label) => suiteFiles(suite, label, { coreDir, expRoot });
  const write = (suite, label, kind, rows) => writeFileSync(files(suite, label)[kind], jsonl(rows));
  return { root, files, write };
}

const row = (suite, arm, sc, rep, armHash, extra = {}) => ({
  key: `sonnet|${arm}|${sc}|${rep}`, model: 'sonnet', arm, sc, rep, suite, dir: `/runs/main/${suite}/sonnet_${arm}_${sc}_${rep}`,
  costUsd: 0.1, label: 'main', kitCommit: '5e3cdcc', armHash, addendumSeen: false, ...extra,
});

test('suiteFiles: core results/verdicts beside run.mjs, results-benchmark/verdicts-benchmark in each experiment', () => {
  const f = suiteFiles('core', 'main', { coreDir: '/b', expRoot: '/e' });
  assert.deepEqual(f, { results: '/b/results.jsonl', verdicts: '/b/verdicts.jsonl' });
  assert.deepEqual(suiteFiles('trial-fixes', 'cp3', { coreDir: '/b', expRoot: '/e' }), {
    results: '/e/trial-fixes/results-benchmark-cp3.jsonl',
    verdicts: '/e/trial-fixes/verdicts-benchmark-cp3.jsonl',
  });
});

test('import-arm copies the arm\'s rows and verdicts of every suite, relabelled, dir kept, other arms left', () => {
  const t = tree();
  t.write('core', 'main', 'results', [row('core', 'fork', 'L1-long-plan', 1, 'f1'), row('core', 'A', 'L1-long-plan', 1, 'a1'), row('core', 'fork', '1-grounding', 1, 'f1')]);
  t.write('core', 'main', 'verdicts', [
    { key: 'sonnet|fork|L1-long-plan|1', plan_names_screen_items_ac: true },
    { key: 'sonnet|A|L1-long-plan|1', plan_names_screen_items_ac: false },
  ]);
  t.write('trial-fixes', 'main', 'results', [row('trial-fixes', 'fork', 'F1-x', 1, 'f1'), row('trial-fixes', 'AB', 'F1-x', 1, 'ab1')]);
  t.write('trial-fixes', 'main', 'verdicts', [{ key: 'sonnet|fork|F1-x|1', flag: true }]);

  const r = importArm({ from: 'main', to: 'cp3', arms: ['fork'], currentHashes: { fork: 'f1' }, files: t.files });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.copied, { core: { results: 2, verdicts: 1 }, 'trial-fixes': { results: 1, verdicts: 1 } });

  const core = read(t.files('core', 'cp3').results);
  assert.deepEqual(core.map((x) => x.key), ['sonnet|fork|L1-long-plan|1', 'sonnet|fork|1-grounding|1']);
  for (const x of core) {
    assert.equal(x.label, 'cp3');
    assert.equal(x.armHash, 'f1');
    assert.equal(x.kitCommit, '5e3cdcc', 'provenance kept');
    assert.match(x.dir, /^\/runs\/main\/core\//, 'dir still points at the archived runs of the source label');
  }
  assert.deepEqual(read(t.files('core', 'cp3').verdicts), [{ key: 'sonnet|fork|L1-long-plan|1', plan_names_screen_items_ac: true }]);
  assert.deepEqual(read(t.files('trial-fixes', 'cp3').results).map((x) => [x.arm, x.label]), [['fork', 'cp3']]);
  assert.deepEqual(read(t.files('trial-fixes', 'cp3').verdicts), [{ key: 'sonnet|fork|F1-x|1', flag: true }]);
  assert.equal(read(t.files('core', 'main').results).length, 3, 'the source label is untouched');
});

test('import-arm runs again without duplicating, and keeps rows the target already has', () => {
  const t = tree();
  t.write('core', 'main', 'results', [row('core', 'fork', 'L1-long-plan', 1, 'f1'), row('core', 'fork', 'L1-long-plan', 2, 'f1')]);
  t.write('core', 'main', 'verdicts', [{ key: 'sonnet|fork|L1-long-plan|1', v: 'main' }, { key: 'sonnet|fork|L1-long-plan|2', v: 'main' }]);
  t.write('core', 'cp3', 'results', [row('core', 'fork', 'L1-long-plan', 2, 'f1', { label: 'cp3', dir: '/runs/cp3/x' })]);
  t.write('core', 'cp3', 'verdicts', [{ key: 'sonnet|fork|L1-long-plan|2', v: 'cp3' }]);
  const opts = { from: 'main', to: 'cp3', arms: ['fork'], currentHashes: { fork: 'f1' }, files: t.files };
  assert.deepEqual(importArm(opts).copied, { core: { results: 1, verdicts: 1 } });
  assert.deepEqual(importArm(opts).copied, { core: { results: 0, verdicts: 0 } });
  const res = read(t.files('core', 'cp3').results);
  assert.deepEqual(res.map((x) => [x.rep, x.dir]), [[2, '/runs/cp3/x'], [1, '/runs/main/core/sonnet_fork_L1-long-plan_1']]);
  assert.deepEqual(read(t.files('core', 'cp3').verdicts).map((v) => v.v), ['cp3', 'main']);
});

test('import-arm refuses, writing nothing, unless the arm hash is one and the same everywhere', () => {
  const cases = [
    ['the current build differs', { fork: 'f2' }, [], /fork: current build f2, label main has f1/],
    ['no current hash', {}, [], /fork: no current arm hash/],
    ['the target has another build', { fork: 'f1' }, [row('core', 'fork', '1-grounding', 1, 'f0', { label: 'cp3' })], /fork: label cp3 already has f0/],
  ];
  for (const [what, currentHashes, target, error] of cases) {
    const t = tree();
    t.write('core', 'main', 'results', [row('core', 'fork', 'L1-long-plan', 1, 'f1')]);
    t.write('trial-fixes', 'main', 'results', [row('trial-fixes', 'fork', 'F1-x', 1, 'f1')]);
    if (target.length) t.write('core', 'cp3', 'results', target);
    const r = importArm({ from: 'main', to: 'cp3', arms: ['fork'], currentHashes, files: t.files });
    assert.ok(r.errors.some((e) => error.test(e)), `${what}: ${r.errors.join('; ')}`);
    assert.equal(r.copied, null, what);
    assert.equal(read(t.files('trial-fixes', 'cp3').results).length, 0, `${what}: nothing written`);
    assert.equal(read(t.files('core', 'cp3').results).length, target.length, `${what}: nothing written`);
  }

  const t = tree();
  t.write('core', 'main', 'results', [row('core', 'fork', 'L1-long-plan', 1, 'f1')]);
  t.write('design-context', 'main', 'results', [row('design-context', 'fork', 'T1-x', 1, 'f9')]);
  const mixed = importArm({ from: 'main', to: 'cp3', arms: ['fork'], currentHashes: { fork: 'f1' }, files: t.files });
  assert.ok(mixed.errors.some((e) => /fork: label main mixes builds f1, f9/.test(e)), mixed.errors.join('; '));

  const empty = importArm({ from: 'main', to: 'cp3', arms: ['fork'], currentHashes: { fork: 'f1' }, files: tree().files });
  assert.ok(empty.errors.some((e) => /fork: label main has no rows/.test(e)), empty.errors.join('; '));

  const same = importArm({ from: 'main', to: 'main', arms: ['fork'], currentHashes: { fork: 'f1' }, files: t.files });
  assert.ok(same.errors.some((e) => /--from and --to are the same label/.test(e)));
});

test('import-arm leaves C2 rows out (another superpowers, report only)', () => {
  const t = tree();
  t.write('core', 'main', 'results', [row('core', 'A', 'L1-long-plan', 1, 'a1'), row('core', 'A', 'C2:L1-long-plan', 1, 'a-c2', { superpowersTag: 'v9' })]);
  const r = importArm({ from: 'main', to: 'cp3', arms: ['A'], currentHashes: { A: 'a1' }, files: t.files });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(read(t.files('core', 'cp3').results).map((x) => x.sc), ['L1-long-plan']);
});
