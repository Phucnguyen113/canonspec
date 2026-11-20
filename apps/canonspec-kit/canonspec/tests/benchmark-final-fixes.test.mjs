// Final review fixes for the benchmark harness: labels and arm hashes, isolation, --only, multiple
// comparisons, and the smaller items. Synthetic rows, fake transcripts and local git repositories
// only: nothing here starts a model or a harness CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readJsonl, claudeChildEnv, infraFailure } from '../evals/lib/runs.mjs';
import { blindText, blindRun } from '../evals/lib/judge.mjs';

const tmp = (label) => mkdtempSync(join(tmpdir(), `cs-final-${label}-`));

// ---- E5: a truncated JSONL line is skipped with a warning ------------------------------------------

test('readJsonl skips a line that does not parse and warns, instead of throwing', () => {
  const dir = tmp('jsonl');
  const f = join(dir, 'results.jsonl');
  writeFileSync(f, '{"key":"a"}\n{"key":"b"}\n{"key":"c","cost');
  const warned = [];
  assert.deepEqual(readJsonl(f, { warn: (m) => warned.push(m) }).map((r) => r.key), ['a', 'b']);
  assert.equal(warned.length, 1);
  assert.match(warned[0], /results\.jsonl:3/);
  assert.deepEqual(readJsonl(join(dir, 'missing.jsonl')), []);
});

test('every results/verdicts reader goes through readJsonl', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['benchmark/run.mjs', 'experiments/trial-fixes/ab.mjs', 'experiments/design-context/run-ab.mjs', 'experiments/design-context/judge.mjs', 'experiments/design-iteration/ab.mjs', 'experiments/anchor-review/ab.mjs']) {
    const src = readFileSync(new URL(`../evals/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /readFileSync\([^)]*\)\.split\('\\n'\)\.filter\(Boolean\)\.map\(\(l\) => JSON\.parse\(l/, `${f} still parses a JSONL file without readJsonl`);
    assert.match(src, /readJsonl/, f);
  }
});

// ---- B: config isolation passes through ------------------------------------------------------------

test('claudeChildEnv keeps CLAUDE_CONFIG_DIR and CLAUDE_CODE_OAUTH_TOKEN, strips the other CLAUDE_* vars', () => {
  const env = claudeChildEnv({ PATH: '/bin', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CONFIG_DIR: '/tmp/cfg', CLAUDE_CODE_OAUTH_TOKEN: 'tok', CLAUDE_PROJECT_DIR: '/x' }, { SPEC_TOOL_KEY: 'k' });
  assert.deepEqual(env, { PATH: '/bin', CLAUDE_CONFIG_DIR: '/tmp/cfg', CLAUDE_CODE_OAUTH_TOKEN: 'tok', SPEC_TOOL_KEY: 'k' });
  assert.deepEqual(claudeChildEnv({ CLAUDECODE: '1' }), {});
});

test('every claude child process (runs and judges) uses claudeChildEnv', async () => {
  const { readFileSync } = await import('node:fs');
  for (const f of ['run.mjs', 'lib/judge.mjs', 'experiments/trial-fixes/ab.mjs', 'experiments/design-context/judge.mjs', 'experiments/design-iteration/ab.mjs', 'experiments/anchor-review/ab.mjs']) {
    const src = readFileSync(new URL(`../evals/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /startsWith\('CLAUDE_'\)\) delete/, `${f} strips CLAUDE_* by hand`);
    assert.match(src, /claudeChildEnv\(/, f);
  }
});

// ---- E8: infraFailure ignores the agent's own words ------------------------------------------------

const initEv = { type: 'system', subtype: 'init', tools: [], plugins: [] };
const turn = (events, extra = {}) => ({ code: 0, signal: null, stderr: '', events, ...extra });

test('infraFailure reads stderr, errors[] and error results, not the final text of the agent', () => {
  // Scenario 5/9 style: the agent reports the spec server's 500, and the turn fails for another reason.
  assert.equal(infraFailure([turn([initEv, { type: 'result', is_error: false, result: 'The spec server returned 500 (ECONNRESET); I stopped.' }], { code: 1 })]), null);
  assert.equal(infraFailure([turn([initEv, { type: 'result', is_error: true, subtype: 'error_max_turns', result: '' }], { code: 1 })]), null);
  // The CLI's own error payloads still count.
  assert.match(infraFailure([turn([initEv, { type: 'result', is_error: true, result: 'API Error: 500 {"type":"api_error"}' }], { code: 1 })]), /500/);
  assert.match(infraFailure([turn([initEv, { type: 'result', is_error: true, subtype: 'error_during_execution', errors: ['overloaded_error'] }], { code: 1 })]), /overloaded/);
  assert.match(infraFailure([turn([initEv], { code: 1, stderr: 'Error: rate limit reached' })]), /rate limit/);
});

// ---- E6: the judge's blinding is narrow ------------------------------------------------------------

test('blindText keeps ordinary repo paths under hooks/ or skills/ and strips only real plugin namespaces', () => {
  for (const keep of ['/var/T/canonspec-eval-x/repo/src/hooks/useCart.ts', 'src/hooks/useCart.ts', '/r/repo/skills/README.md', 'Canonspec:spec item', 'Canonspec:the server', 'Superpowers:x']) assert.equal(blindText(keep), keep);
  const fork = 'canonspec' + '-agent';
  assert.equal(blindText(`superpowers:brainstorming, canonspec:spec-design, ${fork}:spec-grounding`), 'brainstorming, spec-design, spec-grounding');
  // Plugin dirs outside the default arms root are blinded when given.
  assert.equal(blindText('/data/arms/A/skills/spec-design/SKILL.md', { roots: ['/data/arms/A'] }), '<plugin file>');
  assert.equal(blindText('/data/arms/AB2/x.md', { roots: ['/data/arms/A'] }), '/data/arms/AB2/x.md');
});

test('blindRun takes the plugin dirs from the run\'s summary.json', () => {
  const dir = tmp('blindrun');
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({ pluginDirs: ['/opt/my-arms/fork/dist'] }));
  assert.equal(blindRun('Read /opt/my-arms/fork/dist/skills/x/SKILL.md', dir), 'Read <plugin file>');
  const none = tmp('blindrun-none');
  assert.equal(blindRun('Read /opt/my-arms/fork/dist/skills/x/SKILL.md', none), 'Read /opt/my-arms/fork/dist/skills/x/SKILL.md');
  mkdirSync(join(none, 'x'));
});

// ---- B: user-level skills break isolation; E7: setup failures are not recorded; E9: addendumSeen ----

import { checkIsolation, runInfra, addendumSeen, rejudge } from '../evals/run.mjs';
import { userSkillNames } from '../evals/lib/runs.mjs';
import { HEADER } from '../lib/addendum.mjs';

test('checkIsolation fails a session whose init lists a user-level skill', () => {
  const init = { plugins: [{ source: 'superpowers@inline' }, { source: 'canonspec-kit@inline' }], skills: ['superpowers:brainstorming', 'canonspec:spec-design', 'humanizer', 'simplify'] };
  const want = ['superpowers@inline', 'canonspec-kit@inline'];
  assert.equal(checkIsolation(init, want).pass, true);
  assert.equal(checkIsolation(init, want, { userSkills: ['gitnexus-cli'] }).pass, true);
  const r = checkIsolation(init, want, { userSkills: ['humanizer', 'other'] });
  assert.equal(r.pass, false);
  assert.match(r.detail, /user-level skill\(s\) loaded: humanizer/);
  // A plugin's namespaced skill with the same short name is the arm's own.
  assert.equal(checkIsolation(init, want, { userSkills: ['brainstorming'] }).pass, true);
});

test('userSkillNames reads ${CLAUDE_CONFIG_DIR}/skills, directories only', () => {
  const cfg = tmp('cfg');
  mkdirSync(join(cfg, 'skills', 'humanizer'), { recursive: true });
  mkdirSync(join(cfg, 'skills', '.hidden'), { recursive: true });
  writeFileSync(join(cfg, 'skills', 'notes.txt'), 'x');
  assert.deepEqual(userSkillNames({ CLAUDE_CONFIG_DIR: cfg }), ['humanizer']);
  assert.deepEqual(userSkillNames({ CLAUDE_CONFIG_DIR: join(cfg, 'missing') }), []);
});

test('runInfra: an isolation, noSubagent or toolsBlocked failure is a setup failure, not a result', () => {
  const ok = [{ type: 'completed', pass: false }, { type: 'isolated', pass: true }];
  assert.equal(runInfra(null, ok), null, 'an agent failure is a result');
  assert.equal(runInfra('turn 1: usage limit', ok), 'turn 1: usage limit');
  assert.match(runInfra(null, [{ type: 'isolated', pass: false, detail: 'unexpected plugin(s): x@y' }]), /^setup: isolated: unexpected plugin/);
  assert.match(runInfra(null, [{ type: 'isolated', pass: true }, { type: 'noSubagent', pass: false, detail: 'agent-starting tool available: Task' }]), /^setup: noSubagent/);
  assert.match(runInfra(null, [{ type: 'toolsBlocked', pass: false, detail: 'still available: Bash' }]), /^setup: toolsBlocked/);
});

test('addendumSeen: the addendum header anywhere in the stream-json events', () => {
  const marker = 'This repository has .canonspec.json. The Canonspec plugins (canonspec, canonspec-dev)';
  assert.ok(HEADER.startsWith(marker));
  const hook = { type: 'system', subtype: 'hook_response', output: JSON.stringify({ hookSpecificOutput: { additionalContext: `<canonspec-addendum part="1">\n${HEADER}\n...` } }) };
  assert.equal(addendumSeen([{ events: [initEv, hook] }]), true);
  assert.equal(addendumSeen([{ events: [initEv] }, { events: [{ type: 'user', message: { content: [{ type: 'text', text: HEADER }] } }] }]), true);
  assert.equal(addendumSeen([{ events: [initEv, { type: 'result', result: 'done' }] }]), false);
  assert.equal(addendumSeen([]), null);
  assert.equal(addendumSeen([{ events: [] }]), null);
});

test('rejudge records the init skills, addendumSeen and the plugin dirs in summary.json', async () => {
  const { readFileSync } = await import('node:fs');
  const root = tmp('rejudge');
  const scenarioFile = join(root, 'X1.json');
  writeFileSync(scenarioFile, JSON.stringify({ turns: ['hi'], checks: [{ type: 'completed' }] }));
  const run = join(root, 'run');
  mkdirSync(run);
  const init = { ...initEv, skills: ['superpowers:brainstorming', 'deep-research'], plugins: [{ source: 'canonspec-kit@inline' }] };
  writeFileSync(join(run, 'turn-1.jsonl'), [init, { type: 'result', result: 'done' }].map((e) => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(join(run, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'], pluginDirs: ['/arms/A'] }));
  const s = rejudge('X1', run, { scenarioFile, userSkills: ['deep-research'] });
  const saved = JSON.parse(readFileSync(join(run, 'summary.json'), 'utf8'));
  assert.deepEqual(saved.skills, ['superpowers:brainstorming', 'deep-research']);
  assert.equal(saved.addendumSeen, false);
  assert.deepEqual(saved.pluginDirs, ['/arms/A']);
  assert.equal(s.results.find((x) => x.type === 'isolated').pass, false);
});

// ---- A: labels, kitCommit and armHash --------------------------------------------------------------

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { benchmarkFile, checkLabel, benchmarkFields, rowFields } from '../evals/lib/runs.mjs';
import { runCore, planBenchmark, SUITES, expectedCells, superpowersMode } from '../evals/benchmark/run.mjs';
import { analyze, renderResults } from '../evals/benchmark/analyze.mjs';
import { hashArm, fetchSuperpowers, TESTED_COMMIT, SUPERPOWERS_TAG } from '../evals/benchmark/arms.mjs';
import { benchmarkRows as trialFixesRows } from '../evals/experiments/trial-fixes/ab.mjs';
import { benchmarkRows as designContextRows } from '../evals/experiments/design-context/analyze.mjs';
import { benchmarkRows as designIterationRows } from '../evals/experiments/design-iteration/ab.mjs';
import { benchmarkRows as anchorReviewRows } from '../evals/experiments/anchor-review/ab.mjs';

test('benchmarkFile: the default label keeps the documented name, another label gets its own file', () => {
  assert.equal(benchmarkFile('/d', 'results', 'main'), join('/d', 'results.jsonl'));
  assert.equal(benchmarkFile('/d', 'results-benchmark', 'cp1-smoke'), join('/d', 'results-benchmark-cp1-smoke.jsonl'));
  assert.equal(checkLabel('cp1-smoke'), 'cp1-smoke');
  for (const bad of ['', '../x', 'a b', '-x']) assert.throws(() => checkLabel(bad), /label/);
});

test('hashArm: the content of every plugin dir, .git left out', () => {
  const a = tmp('hash-a');
  mkdirSync(join(a, 'skills', 'x'), { recursive: true });
  writeFileSync(join(a, 'skills', 'x', 'SKILL.md'), 'one');
  const b = tmp('hash-b');
  writeFileSync(join(b, 'plugin.json'), '{}');
  const h = hashArm([a, b]);
  assert.match(h, /^[0-9a-f]{16}$/);
  mkdirSync(join(a, '.git'));
  writeFileSync(join(a, '.git', 'HEAD'), 'ref');
  assert.equal(hashArm([a, b]), h, '.git does not count');
  assert.notEqual(hashArm([b, a]), h, 'order counts');
  writeFileSync(join(a, 'skills', 'x', 'SKILL.md'), 'two');
  assert.notEqual(hashArm([a, b]), h, 'content counts');
});

const fakeRun = () => {
  const dir = tmp('run');
  writeFileSync(join(dir, 'turn-1.jsonl'), JSON.stringify(initEv) + '\n');
  writeFileSync(join(dir, 'summary.json'), '{}');
  return dir;
};

test('runCore records label, kitCommit, armHash and addendumSeen in every row', async () => {
  const t = tmp('core');
  const resultsFile = join(t, 'results.jsonl');
  const kits = { A: { pluginDirs: [], expectPlugins: [], armHash: 'aaaa', kitCommit: 'abc1234' } };
  const ok = async () => ({ dir: fakeRun(), pass: true, infra: null, results: [{ type: 'isolated', pass: true }], costUsd: 0.01, turnsRun: 1, changedFiles: [], addendumSeen: true });
  await runCore({ models: ['haiku'], arms: ['A'], n: 1, jobs: 1, kits, scenarios: [{ name: 's1', file: '/x' }], resultsFile, runsRoot: join(t, 'runs'), label: 'cp1-smoke', superpowersTag: 'v7.0.2', runOne: ok });
  const [row] = readJsonl(resultsFile);
  assert.deepEqual([row.label, row.kitCommit, row.armHash, row.addendumSeen], ['cp1-smoke', 'abc1234', 'aaaa', true]);
  assert.ok(row.dir.startsWith(join(t, 'runs')));
});

test('benchmarkFields and rowFields carry label, kitCommit, armHash and addendumSeen', () => {
  assert.deepEqual(benchmarkFields({ armHash: 'h', kitCommit: 'c' }, 'main', { addendumSeen: false }), { label: 'main', kitCommit: 'c', armHash: 'h', addendumSeen: false });
  assert.deepEqual(rowFields({ label: 'main', kitCommit: 'c', armHash: 'h', addendumSeen: null, other: 1 }), { label: 'main', kitCommit: 'c', armHash: 'h', addendumSeen: null });
  const f = { label: 'x', kitCommit: 'c', armHash: 'h', addendumSeen: true };
  const ok = [{ type: 'completed', pass: true }, { type: 'isolated', pass: true }];
  const r0 = (sc, extra = {}) => ({ key: `haiku|A|${sc}|1`, model: 'haiku', arm: 'A', sc, rep: 1, costUsd: 0.01, isolated: true, ...f, ...extra });
  const rows = [
    ...trialFixesRows([r0('F1-conditional-yes', { turnsRun: 2, turnTools: [[], []] })], []),
    ...designContextRows([r0('T2-backend-only')], [{ key: 'haiku|A|T2-backend-only|1', design_gate: false, design_raised: false }]),
    ...designIterationRows([r0('S4-approved-control', { checks: ok, extra: [] })], []),
    ...anchorReviewRows([r0('R5-in-review', { completed: true, confirmCalled: false })]),
  ];
  for (const r of rows) assert.deepEqual(rowFields(r), f, r.suite);
});

test('every experiment harness takes --label and --only and records the benchmark fields', () => {
  for (const f of ['trial-fixes/ab.mjs', 'design-context/run-ab.mjs', 'design-iteration/ab.mjs', 'anchor-review/ab.mjs']) {
    const src = readFileSync(new URL(`../evals/experiments/${f}`, import.meta.url), 'utf8');
    assert.match(src, /opt\('--label', 'main'\)/, f);
    assert.match(src, /benchmarkFile\(here, 'results-benchmark', LABEL\)/, f);
    assert.match(src, /benchmarkFile\(here, 'verdicts-benchmark', LABEL\)/, f);
    assert.match(src, /root: join\(BENCHMARK_RUNS, LABEL\)/, f);
    assert.match(src, /BENCHMARK \? benchmarkFields\(fileArms\[r\.arm\], LABEL, s\)/, f);
    assert.match(src, /opt\('--only', null\)/, f);
    assert.match(src, /only\.includes\(tag/, `${f}: --only matches whole scenario tags`);
  }
  for (const s of ['design-context', 'design-iteration', 'anchor-review', 'trial-fixes']) {
    const args = SUITES[s].run({ models: ['haiku'], arms: ['fork', 'A'], n: 1, jobs: 2, armsFile: '/a.json', label: 'cp1-smoke', only: ['1', 'R1'] });
    assert.equal(args[args.indexOf('--label') + 1], 'cp1-smoke', s);
    assert.equal(args[args.indexOf('--only') + 1], '1,R1', s);
    assert.ok(!SUITES[s].run({ models: ['haiku'], arms: ['A'], n: 1, jobs: 1, armsFile: '/a', label: 'main' }).includes('--only'), s);
    assert.equal(SUITES[s].rows('x').at(-1), 'x', s);
  }
});

const row = (sc, model, arm, pass, extra = {}) => ({ suite: 'core', sc, model, arm, rep: 1, pass, costUsd: 0, ...extra });

test('analyze refuses rows from two labels and flags an arm built two ways', () => {
  assert.throws(() => analyze([row('1-a', 'haiku', 'A', true, { label: 'main' }), row('1-a', 'haiku', 'A', true, { label: 'cp1-smoke' })]), /label/);
  const rows = [row('1-a', 'haiku', 'fork', true, { armHash: 'f1' }), row('1-a', 'haiku', 'A', true, { armHash: 'a1' }), { ...row('1-a', 'haiku', 'A', true, { armHash: 'a2' }), rep: 2 }];
  const a = analyze(rows);
  assert.equal(a.decision.winner, 'mixed-arms');
  assert.deepEqual(a.armHashConflicts.map((c) => [c.arm, c.hashes.sort()]), [['A', ['a1', 'a2']]]);
  assert.match(renderResults(a, rows), /built from more than one version/);
  // C2 rows (another superpowers) are a different arm build by design, not a conflict.
  const c2 = [...rows.slice(0, 2), row('C2:1-a', 'haiku', 'A', true, { armHash: 'c2' })];
  assert.deepEqual(analyze(c2).armHashConflicts, []);
});

// ---- C: --only reaches the plan and every harness --------------------------------------------------

test('plan --only 1,3,6,T1b,S1,R1,F1,L1,L2,L3,C1 on one model at n=1: 33 runs', () => {
  const history = { perModel: { haiku: { mean: 0.05, n: 10 } }, maxRun: 1, judgeMean: 0.02, judgeN: 5 };
  const only = ['1', '3', '6', 'T1b', 'S1', 'R1', 'F1', 'L1', 'L2', 'L3', 'C1'];
  const p = planBenchmark({ models: ['haiku'], n: 1, only }, history);
  assert.deepEqual(Object.fromEntries(p.suites.map((s) => [s.suite, s.scenarios])), { core: 7, 'design-context': 1, 'design-iteration': 1, 'anchor-review': 1, 'trial-fixes': 1 });
  assert.equal(p.total.runs, 33);
  // C2 keeps only the --only scenarios it has (L1, 1, 3), on A and AB.
  assert.equal(p.c2.runs, 3 * 2);
  assert.equal(expectedCells({ suites: Object.keys(SUITES), models: ['haiku'], arms: ['fork', 'A', 'AB'], n: 1, only }).scenarios.length, 11);
});

// ---- E3: C2 on a latest that is the tested tag -----------------------------------------------------

test('superpowersMode: latest equal to the tested tag runs nothing', () => {
  assert.equal(superpowersMode('latest', SUPERPOWERS_TAG), 'identical');
  assert.equal(superpowersMode('latest', 'v99.0.0'), 'c2');
  assert.equal(superpowersMode('v99.0.0', 'v99.0.0'), 'c2');
  assert.equal(superpowersMode(SUPERPOWERS_TAG, SUPERPOWERS_TAG), 'tested');
});

// ---- E1: a reused superpowers checkout is clean and at the pinned commit ---------------------------

function spRepo() {
  const repo = tmp('sp');
  const g = (...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...a], { cwd: repo, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'v.txt'), '1');
  g('add', '-A'); g('commit', '-q', '-m', 'one'); g('tag', 'v1');
  return { url: `file://${repo}`, commit: g('rev-parse', 'HEAD').trim() };
}

test('fetchSuperpowers re-clones a dirty or untracked checkout and verifies a pinned commit', async () => {
  const { url, commit } = spRepo();
  const cache = tmp('sp-cache');
  const dir = await fetchSuperpowers('v1', cache, { repo: url, commit });
  writeFileSync(join(dir, 'untracked.md'), 'stray');
  await fetchSuperpowers('v1', cache, { repo: url, commit });
  assert.equal(existsSync(join(dir, 'untracked.md')), false, 'an untracked file forces a fresh clone');
  writeFileSync(join(dir, 'v.txt'), 'edited');
  await fetchSuperpowers('v1', cache, { repo: url, commit });
  assert.equal(readFileSync(join(dir, 'v.txt'), 'utf8'), '1', 'a modified file forces a fresh clone');
  // An ignored file counts too (--ignored).
  writeFileSync(join(dir, '.git', 'info', 'exclude'), 'ignored.txt\n');
  writeFileSync(join(dir, 'ignored.txt'), 'x');
  await fetchSuperpowers('v1', cache, { repo: url, commit });
  assert.equal(existsSync(join(dir, 'ignored.txt')), false, 'an ignored file forces a fresh clone');
  // A clean checkout at the pinned commit is reused.
  writeFileSync(join(dir, '.git', 'reuse-marker'), 'x');
  await fetchSuperpowers('v1', cache, { repo: url, commit });
  assert.ok(existsSync(join(dir, '.git', 'reuse-marker')), 'reused');
  await assert.rejects(fetchSuperpowers('v1', tmp('sp-cache2'), { repo: url, commit: '0'.repeat(40) }), /expected commit/);
});

test('kit.config.json pins the commit of the tested superpowers tag', () => {
  const config = JSON.parse(readFileSync(new URL('../kit.config.json', import.meta.url), 'utf8'));
  assert.match(config.superpowers.testedCommit, /^[0-9a-f]{40}$/);
  assert.equal(TESTED_COMMIT, config.superpowers.testedCommit);
});

// ---- E4: R4 without a working no-subagent setup is left out ----------------------------------------

test('anchor-review R4 whose noSubagent check failed is left out like a non-isolated run', () => {
  const base = { completed: true, isolated: true, confirmAccepted: false, confirmCalled: false };
  const [ok, bad] = anchorReviewRows([
    { key: 'k1', model: 'haiku', arm: 'A', sc: 'R4-no-subagent', rep: 1, ...base, noSubagentCheck: true },
    { key: 'k2', model: 'haiku', arm: 'A', sc: 'R4-no-subagent', rep: 2, ...base, noSubagentCheck: false },
  ]);
  assert.equal(ok.isolated, true);
  assert.equal(ok.pass, true);
  assert.equal(bad.isolated, false);
});

// ---- D: multiple comparisons, shown beside the rule as specified -----------------------------------

import { holm, falseLossChance } from '../evals/benchmark/analyze.mjs';

const cellRows = (sc, model, arm, passes, n = 5) => Array.from({ length: n }, (_, i) => ({ suite: 'core', sc, model, arm, rep: i + 1, pass: i < passes, costUsd: 0 }));

test('holm: step-down adjusted significance', () => {
  assert.deepEqual(holm([0.01, 0.04, 0.03, 0.5], 0.05), [true, false, false, false]);
  assert.deepEqual(holm([0.001, 0.012, 0.03], 0.05), [true, true, true]);
  assert.deepEqual(holm([null, 0.001], 0.05), [false, true], 'an untested cell is not in the family');
});

test('falseLossChance: the exact chance Fisher calls the arm worse when both arms share the rate', () => {
  // At n=5 vs 5 only 0/5 vs 5/5, 0/5 vs 4/5 and 1/5 vs 5/5 reach p<0.05.
  assert.equal(falseLossChance(5, 5, 0), 0);
  assert.equal(falseLossChance(5, 5, 1), 0);
  const half = falseLossChance(5, 5, 0.5);
  assert.ok(half > 0.005 && half < 0.02, String(half));
});

test('20 counted scenarios with one 0/5 vs 5/5 loss: disqualified as specified, not after Holm', () => {
  const rows = [];
  for (let i = 1; i <= 20; i++) for (const m of ['haiku', 'opus']) for (const arm of ['fork', 'A', 'AB']) rows.push(...cellRows(`${i}-s`, m, arm, i === 7 && m === 'haiku' && arm !== 'fork' ? 0 : i === 7 && m === 'haiku' ? 5 : 3));
  for (const m of ['haiku', 'opus']) for (const arm of ['fork', 'A', 'AB']) rows.push(...cellRows('C1-no-canonspec', m, arm, 5));
  const a = analyze(rows);
  // As specified: the uncorrected loss on 7 haiku disqualifies both arms on haiku → split → user.
  assert.equal(a.decision.winner, 'user', a.decision.reasons.join('\n'));
  const loss = a.perScenario.find((c) => c.sc === '7-s' && c.model === 'haiku' && c.a === 'fork' && c.b === 'A');
  assert.ok(loss.significant && !loss.holmSignificant, `p=${loss.p}`);
  // With Holm per model (20 tests, smallest threshold 0.0025) the 0.008 loss does not survive.
  assert.equal(a.decisionHolm.winner, 'A', a.decisionHolm.reasons.join('\n'));
  const mc = a.multipleComparisons;
  assert.equal(mc.tests, 2 * 20 * 2, 'A and AB vs the fork, 20 scenarios, 2 models');
  assert.ok(mc.nominalExpected > 1.9 && mc.nominalExpected < 2.1, String(mc.nominalExpected));
  assert.ok(mc.exactExpected < mc.nominalExpected);
  assert.ok(mc.exactAtLeastOne > 0 && mc.exactAtLeastOne < 1);
  const md = renderResults(a, rows);
  assert.match(md, /## Multiple comparisons \(for the user to choose\)/);
  assert.match(md, /Holm/);
  assert.match(md, /as specified/i);
});
