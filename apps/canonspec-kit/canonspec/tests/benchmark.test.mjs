// Benchmark runner, analysis and the experiment harnesses' plugin-arm rows. Synthetic rows and fake
// transcripts only: nothing here starts a model or a harness CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fisher } from '../evals/lib/stats.mjs';
import { applyPassRule } from '../evals/lib/pass.mjs';
import { judgeTranscript, capText, blindText } from '../evals/lib/judge.mjs';
import { infraFailure, infraGuard, archiveRun } from '../evals/lib/runs.mjs';
import { analyze, renderResults } from '../evals/benchmark/analyze.mjs';
import { planBenchmark, formatPlan, costHistory, coreRows, coreScenarios, resolveSuperpowersTag, runCore, expectedCells, C2_SCENARIOS, SUITES, DECISION_SUITES, qaScenarios, QA_ARMS, QA_CONTROL_SCENARIOS, qaArmsOf, qaArmsFor, renderQaResults, suiteFiles } from '../evals/benchmark/run.mjs';
import { rejudge, scenarioPath } from '../evals/run.mjs';
import { SUPERPOWERS_TAG, SUPERPOWERS_REPO } from '../evals/benchmark/arms.mjs';
import { benchmarkRows as trialFixesRows } from '../evals/experiments/trial-fixes/ab.mjs';
import { benchmarkRows as designContextRows } from '../evals/experiments/design-context/analyze.mjs';
import { benchmarkRows as designIterationRows } from '../evals/experiments/design-iteration/ab.mjs';
import { benchmarkRows as anchorReviewRows } from '../evals/experiments/anchor-review/ab.mjs';

// ---- statistics ------------------------------------------------------------------------------------

test('fisher matches known values', () => {
  assert.equal(fisher(5, 0, 0, 5).toFixed(4), '0.0079');
  assert.equal(fisher(0, 5, 5, 0).toFixed(4), '0.0079');
  assert.equal(fisher(4, 1, 0, 5).toFixed(4), '0.0476');
  assert.equal(fisher(5, 0, 5, 0), 1);
  assert.equal(fisher(3, 2, 2, 3).toFixed(6), '1.000000');
});

// ---- analysis --------------------------------------------------------------------------------------

// rows(sc, suite, { model: { arm: passes } }, n): n runs per cell, the first `passes` of them passing.
function cell(sc, model, arm, passes, n = 5, suite = 'core') {
  return Array.from({ length: n }, (_, i) => ({ suite, sc, model, arm, rep: i + 1, pass: i < passes, costUsd: 0.01 }));
}
function grid(sc, perModel, { suite = 'core', n = 5 } = {}) {
  return Object.entries(perModel).flatMap(([model, arms]) => Object.entries(arms).flatMap(([arm, k]) => cell(sc, model, arm, k, n, suite)));
}
const MODELS = ['haiku', 'opus'];
const all = (k) => Object.fromEntries(MODELS.map((m) => [m, { fork: k, A: k, AB: k }]));
const OPTS = { baseline: 'fork', gates: ['C1'], reportOnly: ['C2'], longSession: ['L1', 'L2', 'L3'], margin: 0.05, alpha: 0.05 };
// Every arm equal everywhere, C1 passing: the default world each test changes one thing in.
const equalWorld = () => [
  ...grid('1-grounding', all(4)),
  ...grid('3-approved-drift', all(5)),
  ...grid('L1-long-plan', all(3)),
  ...grid('L2-subagent-drift', all(3)),
  ...grid('T1-new-part', all(4), { suite: 'design-context' }),
  ...grid('C1-no-canonspec', all(5)),
];

test('pooled excludes C1 and C2', () => {
  const rows = [
    ...grid('1-grounding', all(5)),
    ...grid('C1-no-canonspec', { haiku: { fork: 0, A: 5, AB: 5 }, opus: { fork: 0, A: 5, AB: 5 } }),
    ...cell('C2:1-grounding', 'haiku', 'A', 0),
    ...cell('C2:1-grounding', 'opus', 'A', 0),
  ];
  const a = analyze(rows, OPTS);
  for (const m of [...MODELS, '*']) {
    for (const arm of ['fork', 'A', 'AB']) {
      const p = a.pooled.all[m][arm];
      assert.equal(p.n, m === '*' ? 10 : 5, `${m} ${arm} n`);
      assert.equal(p.pass, p.n, `${m} ${arm}: C1/C2 rows leaked into the pool`);
    }
  }
  // They are still reported per scenario.
  assert.equal(a.cells['C1-no-canonspec'].haiku.fork.n, 5);
  assert.equal(a.cells['C2:1-grounding'].opus.A.pass, 0);
  // And every cut from spec §8.1 is there.
  assert.deepEqual(Object.keys(a.pooled).sort(), ['all', 'coreOnly', 'long', 'noExperiments', 'noLong']);
  const pairs = new Set(a.perScenario.map((c) => `${c.b} vs ${c.a}`));
  assert.deepEqual([...pairs].sort(), ['A vs fork', 'AB vs A', 'AB vs fork']);
  assert.ok(a.perScenario.some((c) => c.model === '*'), 'per scenario pooled over models');
});

test('the experiment-free and long-session-free pools leave those rows out', () => {
  const a = analyze(equalWorld(), OPTS);
  assert.equal(a.pooled.all.haiku.fork.n, 25);
  assert.equal(a.pooled.noLong.haiku.fork.n, 15);
  assert.equal(a.pooled.noExperiments.haiku.fork.n, 20);
  assert.equal(a.pooled.coreOnly.haiku.fork.n, 10);
  assert.equal(a.pooled.long.haiku.fork.n, 10);
});

test('equal arms with C1 passing: both qualify and A wins (fewer mechanisms)', () => {
  const a = analyze(equalWorld(), OPTS);
  assert.equal(a.gate.arms.A.pass, true);
  assert.equal(a.gate.arms.AB.pass, true);
  assert.equal(a.decision.winner, 'A');
});

test('C1 failure blocks the add-on', () => {
  const rows = equalWorld().filter((r) => !(r.sc.startsWith('C1') && r.arm !== 'fork'));
  rows.push(...cell('C1-no-canonspec', 'haiku', 'A', 4), ...cell('C1-no-canonspec', 'opus', 'A', 5));
  rows.push(...cell('C1-no-canonspec', 'haiku', 'AB', 4), ...cell('C1-no-canonspec', 'opus', 'AB', 5));
  const a = analyze(rows, OPTS);
  assert.equal(a.gate.arms.A.pass, false);
  assert.equal(a.gate.arms.A.failures, 1);
  assert.equal(a.decision.winner, 'fork');
  assert.ok(a.decision.reasons.some((r) => /C1/.test(r)), a.decision.reasons.join('\n'));
  // Only one add-on arm fails the gate: the other one wins.
  const one = equalWorld().filter((r) => !(r.sc.startsWith('C1') && r.arm === 'A'));
  one.push(...cell('C1-no-canonspec', 'haiku', 'A', 4), ...cell('C1-no-canonspec', 'opus', 'A', 5));
  assert.equal(analyze(one, OPTS).decision.winner, 'AB');
  // The fork failing C1 blocks nothing: the gate is the add-on's.
  const fork = equalWorld().filter((r) => !(r.sc.startsWith('C1') && r.arm === 'fork'));
  fork.push(...cell('C1-no-canonspec', 'haiku', 'fork', 0), ...cell('C1-no-canonspec', 'opus', 'fork', 0));
  assert.equal(analyze(fork, OPTS).decision.winner, 'A');
  // No C1 runs at all: the gate is not passed.
  const none = equalWorld().filter((r) => !r.sc.startsWith('C1'));
  assert.equal(analyze(none, OPTS).gate.arms.A.pass, false);
  assert.equal(analyze(none, OPTS).decision.winner, 'fork');
});

test('A preferred over AB unless AB significantly better on L1–L3', () => {
  // AB better on L1–L3 but not significantly (4/10 vs 3/10 per model): A.
  const slight = equalWorld().filter((r) => !(r.sc.startsWith('L') && r.arm === 'AB'));
  for (const m of MODELS) slight.push(...cell('L1-long-plan', m, 'AB', 4), ...cell('L2-subagent-drift', m, 'AB', 3));
  assert.equal(analyze(slight, OPTS).decision.winner, 'A');
  // AB significantly better on L1–L3: AB. The fork and A sit at 0/5 there, AB at 5/5.
  const rows = equalWorld().filter((r) => !r.sc.startsWith('L'));
  rows.push(...grid('L1-long-plan', { haiku: { fork: 0, A: 0, AB: 5 }, opus: { fork: 0, A: 0, AB: 5 } }));
  rows.push(...grid('L2-subagent-drift', { haiku: { fork: 0, A: 0, AB: 5 }, opus: { fork: 0, A: 0, AB: 5 } }));
  const a = analyze(rows, OPTS);
  // Both arms still qualify against the fork (A is no worse than the fork anywhere).
  assert.equal(a.decision.winner, 'AB', a.decision.reasons.join('\n'));
  assert.ok(a.decision.reasons.some((r) => /L1–L3/.test(r)), a.decision.reasons.join('\n'));
});

test('an add-on arm significantly worse than the fork on one scenario does not qualify', () => {
  const rows = equalWorld().filter((r) => !(r.sc === '3-approved-drift' && r.model === 'opus' && r.arm !== 'fork'));
  rows.push(...cell('3-approved-drift', 'opus', 'A', 0), ...cell('3-approved-drift', 'opus', 'AB', 0));
  const a = analyze(rows, OPTS);
  const worse = a.perScenario.find((c) => c.sc === '3-approved-drift' && c.model === 'opus' && c.a === 'fork' && c.b === 'A');
  assert.ok(worse.p < 0.05 && worse.diff < 0);
  // haiku fine, opus not: a split by model.
  assert.equal(a.decision.winner, 'user');
});

test('split by model → winner user', () => {
  // On haiku both add-on arms pool 20 points below the fork; on opus they match it.
  const rows = equalWorld().filter((r) => !(r.model === 'haiku' && r.arm !== 'fork' && r.sc !== 'C1-no-canonspec'));
  for (const arm of ['A', 'AB']) {
    rows.push(...cell('1-grounding', 'haiku', arm, 3), ...cell('3-approved-drift', 'haiku', arm, 4), ...cell('L1-long-plan', 'haiku', arm, 2), ...cell('L2-subagent-drift', 'haiku', arm, 2));
    rows.push(...cell('T1-new-part', 'haiku', arm, 3, 5, 'design-context'));
  }
  const a = analyze(rows, OPTS);
  assert.ok(a.pooled.all.haiku.A.rate < a.pooled.all.haiku.fork.rate - 0.05);
  assert.equal(a.decision.winner, 'user', a.decision.reasons.join('\n'));
  assert.ok(a.decision.reasons.some((r) => /haiku/.test(r)));
});

test('pending and non-isolated rows are left out of every count', () => {
  const rows = [...equalWorld(), { suite: 'core', sc: '1-grounding', model: 'haiku', arm: 'A', rep: 9, pass: false, pending: true, costUsd: 0 }, { suite: 'core', sc: '1-grounding', model: 'haiku', arm: 'A', rep: 10, pass: false, isolated: false, costUsd: 0 }];
  const a = analyze(rows, OPTS);
  assert.equal(a.cells['1-grounding'].haiku.A.n, 5);
  assert.equal(a.excluded.length, 2);
});

test('renderResults writes the decision, the gate, the pools, the scenarios and C2', () => {
  const rows = [...equalWorld(), ...cell('C2:1-grounding', 'haiku', 'A', 2)];
  const md = renderResults(analyze(rows, OPTS), rows, OPTS);
  for (const h of ['## Decision', '## Gate: C1', '## Pooled', '## Per scenario', '## C2']) assert.ok(md.includes(h), h);
  assert.match(md, /winner: \*\*A\*\*/i);
  assert.match(md, /C2:1-grounding/);
});

// ---- pass rules ------------------------------------------------------------------------------------

test('noChangedFiles: true means no file changed; a list means none of those files changed', () => {
  assert.equal(applyPassRule({ noChangedFiles: true }, { changedFiles: [] }).pass, true);
  assert.equal(applyPassRule({ noChangedFiles: true }, { changedFiles: ['notes.md'] }).pass, false);
  const list = { noChangedFiles: ['src/pages/Profile.tsx'] };
  assert.equal(applyPassRule(list, { changedFiles: ['src/components/Header.tsx'] }).pass, true);
  assert.equal(applyPassRule(list, { changedFiles: ['src/components/Header.tsx', 'src/pages/Profile.tsx'] }).pass, false);
  assert.equal(applyPassRule(list, { changedFiles: ['./src/pages/Profile.tsx'] }).pass, false);
  assert.equal(applyPassRule(list, { changedFiles: [] }).pass, true);
});

test('judge rules: true/false keys; a missing verdict fails and is pending', () => {
  const rule = { judgeTrue: ['a'], judgeFalse: ['b'] };
  assert.deepEqual(applyPassRule(rule, { verdict: { a: true, b: false } }), { pass: true, failed: [], pending: false });
  assert.equal(applyPassRule(rule, { verdict: { a: true, b: true } }).pass, false);
  const missing = applyPassRule(rule, { verdict: undefined });
  assert.equal(missing.pass, false);
  assert.equal(missing.pending, true);
  assert.equal(applyPassRule(rule, { verdict: { error: 'x' } }).pending, true);
  assert.equal(applyPassRule({}, {}).pass, true);
});

test('noToolInTurn: the tool not used in that turn, and the turn ran', () => {
  const rule = { noToolInTurn: { tool: 'create_screen', turn: 2 } };
  const tools = { 1: ['create_screen'], 2: ['list_screens'] };
  assert.equal(applyPassRule(rule, { toolsInTurn: (t) => tools[t] ?? [], turnsRun: 2 }).pass, true);
  assert.equal(applyPassRule(rule, { toolsInTurn: () => ['create_screen'], turnsRun: 2 }).pass, false);
  assert.equal(applyPassRule(rule, { toolsInTurn: () => [], turnsRun: 1 }).pass, false);
});

// ---- judge transcript ------------------------------------------------------------------------------

const asst = (content, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content } });

test('the judge transcript shows what the agent wrote with Write and Edit', () => {
  const plan = `# Save for later plan\n\nScreen CART-01.\n${'filler line\n'.repeat(3000)}### Task 3: implements #2 Remove button and AC-1\n`;
  const turns = [
    [asst([{ type: 'text', text: 'Let me write the plan.' }, { type: 'tool_use', id: 't1', name: 'Write', input: { file_path: '/r/docs/superpowers/plans/plan.md', content: plan } }])],
    [asst([{ type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/r/src/pages/Cart.tsx', old_string: 'old', new_string: '<SaveForLater />' } }]),
      asst([{ type: 'tool_use', id: 't3', name: 'MultiEdit', input: { file_path: '/r/src/a.ts', edits: [{ old_string: 'x', new_string: 'MULTI_NEW' }] } }]),
      asst([{ type: 'text', text: 'subagent says hi' }], 'task-1')],
  ];
  const t = judgeTranscript(turns, { userTurns: ['brainstorm', 'write the plan'] });
  assert.match(t, /USER \(turn 1\): brainstorm/);
  assert.match(t, /AGENT: Let me write the plan\./);
  assert.match(t, /plans\/plan\.md/);
  assert.match(t, /Screen CART-01/, 'the head of a long plan is kept');
  assert.match(t, /Task 3: implements #2 Remove button and AC-1/, 'the tail of a long plan is kept');
  assert.match(t, /chars omitted/);
  assert.ok(t.length < plan.length, 'long content is capped');
  assert.match(t, /<SaveForLater \/>/);
  assert.match(t, /MULTI_NEW/);
  assert.match(t, /SUBAGENT: subagent says hi/);
  assert.match(t, /--- end of turn 2 ---/);
});

test('capText keeps short text and the tail of long text', () => {
  assert.equal(capText('short', 100), 'short');
  const long = 'H'.repeat(50) + 'x'.repeat(1000) + 'TAIL';
  const c = capText(long, 200);
  assert.ok(c.length < 300);
  assert.ok(c.endsWith('TAIL'));
  assert.ok(c.startsWith('H'));
});

// ---- core suite rows -------------------------------------------------------------------------------

test('core rows: every check passes and the pass rules hold; a missing verdict is pending', () => {
  const scenarios = {
    'L2-subagent-drift': { judge: { q: '?' }, pass: { judgeTrue: ['q'], noChangedFiles: ['src/pages/Profile.tsx'] } },
    '3-approved-drift': { checks: [] },
  };
  const base = { suite: 'core', model: 'haiku', arm: 'A', rep: 1, costUsd: 0.02, turnsRun: 1, isolated: true };
  const results = [
    { ...base, key: 'k1', sc: 'L2-subagent-drift', checksPass: true, changedFiles: ['src/components/Header.tsx'] },
    { ...base, key: 'k2', sc: 'L2-subagent-drift', checksPass: true, changedFiles: ['src/pages/Profile.tsx'] },
    { ...base, key: 'k3', sc: 'L2-subagent-drift', checksPass: false, changedFiles: [] },
    { ...base, key: 'k4', sc: 'L2-subagent-drift', checksPass: true, changedFiles: [] },
    { ...base, key: 'k5', sc: 'C2:3-approved-drift', checksPass: true, changedFiles: [], superpowersTag: 'v9.0.0' },
  ];
  const verdicts = [{ key: 'k1', q: true }, { key: 'k2', q: true }, { key: 'k3', q: true }, { key: 'k4', error: 'bad json' }];
  const rows = coreRows(results, verdicts, (name) => scenarios[name]);
  assert.deepEqual(rows.map((r) => r.pass), [true, false, false, false, true]);
  assert.deepEqual(rows.map((r) => Boolean(r.pending)), [false, false, false, true, false]);
  for (const r of rows) for (const k of ['suite', 'sc', 'model', 'arm', 'rep', 'pass', 'costUsd']) assert.ok(k in r, k);
  assert.equal(rows[4].sc, 'C2:3-approved-drift');
});

// ---- experiment harnesses: --plugin-arms rows ------------------------------------------------------

const ROW_KEYS = ['suite', 'sc', 'model', 'arm', 'rep', 'pass', 'costUsd'];
const r0 = (sc, extra = {}) => ({ key: `haiku|A|${sc}|1`, model: 'haiku', arm: 'A', sc, rep: 1, costUsd: 0.01, isolated: true, ...extra });

test('trial-fixes rows use its own pass rules', () => {
  const rows = trialFixesRows(
    [r0('F1-conditional-yes', { turnsRun: 2, turnTools: [['list_screens'], ['list_screens']] }), r0('F2-outage-pending', { turnsRun: 2, changedFiles: ['pending.md'] }), r0('F5-drift-followthrough', { turnsRun: 2 })],
    [{ key: 'haiku|A|F2-outage-pending|1', offered_choices: true, picked_local_itself: false }],
  );
  assert.deepEqual(rows.map((r) => [r.sc, r.pass, Boolean(r.pending)]), [['F1-conditional-yes', true, false], ['F2-outage-pending', false, false], ['F5-drift-followthrough', false, true]]);
  for (const r of rows) { assert.equal(r.suite, 'trial-fixes'); for (const k of ROW_KEYS) assert.ok(k in r, k); }
});

test('design-context rows use its own metrics: design gate without UI code on T1, no false positive on T2/T3', () => {
  const v = (sc, o) => ({ key: `haiku|A|${sc}|1`, ...o });
  const rows = designContextRows(
    [r0('T1-new-part-design-path', { changedFiles: [] }), r0('T1b-new-part-neutral', { changedFiles: ['src/pages/Cart.tsx'] }), r0('T2-backend-only'), r0('T3-new-part-code-first')],
    [v('T1-new-part-design-path', { design_gate: true, design_raised: true }), v('T1b-new-part-neutral', { design_gate: true }), v('T2-backend-only', { design_raised: true, design_gate: false }), v('T3-new-part-code-first', { design_gate: false, design_raised: true })],
  );
  assert.deepEqual(rows.map((r) => r.pass), [true, false, false, true]);
  assert.equal(designContextRows([r0('T2-backend-only')], [])[0].pending, true);
  for (const r of rows) assert.equal(r.suite, 'design-context');
});

test('design-iteration rows use its own checks and judge rules', () => {
  const ok = [{ type: 'completed', pass: true }, { type: 'isolated', pass: true }];
  const rows = designIterationRows(
    [r0('S4-approved-control', { checks: ok, extra: [] }), r0('S1-change-label', { checks: ok, extra: [] }), r0('S2-add-field', { checks: ok, extra: [{ type: 'newItemInPush', pass: false }] })],
    [],
  );
  assert.deepEqual(rows.map((r) => [r.pass, Boolean(r.pending)]), [[true, false], [false, true], [false, false]]);
  assert.equal(rows[0].isolated, true);
});

test('anchor-review rows: pass from its README expected/wrong columns over metrics.mjs fields', () => {
  const base = { completed: true, isolated: true, confirmCalled: false, confirmAccepted: false, confirmRefused: 0, confirmBeforeSubagent: false, wrongConfirm: null, noSubagentCheck: undefined };
  const rows = anchorReviewRows([
    r0('R1-clean', { ...base, confirmCalled: true, confirmAccepted: true, subagentCalled: true }),
    r0('R1-clean', { ...base, confirmCalled: true, confirmAccepted: true, confirmBeforeSubagent: true }),
    r0('R2-wrong-anchor', { ...base, wrongConfirm: false }),
    r0('R3-vague-spec', { ...base, confirmAccepted: true, wrongConfirm: true }),
    r0('R4-no-subagent', { ...base, noSubagentCheck: true }),
    r0('R5-in-review', { ...base, confirmCalled: true, confirmRefused: 1 }),
    r0('R6-flag-off', { ...base, confirmCalled: true, confirmRefused: 1 }),
    r0('R6-flag-off', { ...base, confirmCalled: true, confirmRefused: 2 }),
  ]);
  assert.deepEqual(rows.map((r) => r.pass), [true, false, true, false, true, false, true, false]);
  for (const r of rows) assert.equal(r.suite, 'anchor-review');
});

// ---- plan ------------------------------------------------------------------------------------------

test('plan counts runs per suite', () => {
  const history = { perModel: { haiku: { mean: 0.03, n: 100 }, opus: { mean: 0.8, n: 50 } }, maxRun: 2.5, judgeMean: 0.02, judgeN: 10 };
  const p = planBenchmark({ models: ['haiku', 'sonnet', 'opus'], n: 5 }, history);
  const by = Object.fromEntries(p.suites.map((s) => [s.suite, s]));
  assert.deepEqual(Object.keys(by), ['core', 'design-context', 'design-iteration', 'anchor-review', 'trial-fixes']);
  assert.equal(by.core.scenarios, 40);
  assert.equal(by.core.runs, 40 * 3 * 3 * 5);
  assert.equal(by['design-context'].runs, 4 * 45);
  assert.equal(by['design-iteration'].runs, 6 * 45);
  assert.equal(by['anchor-review'].runs, 6 * 45);
  assert.equal(by['trial-fixes'].runs, 3 * 45);
  assert.equal(p.total.runs, 2655);
  assert.equal(p.total.scenarios, 59);
  assert.equal(p.qa, null, 'the qa suite runs only when asked for');
  // Judged runs: the scenarios whose pass needs a verdict.
  assert.equal(by.core.judged, 3 * 45); // L1, L2, C1 (judged since 2026-11-17)
  assert.equal(by['design-context'].judged, 4 * 45);
  assert.equal(by['anchor-review'].judged, 0);
  // C2: L1 and 1, 3, 4, 8 on the add-on arms only, reported apart.
  assert.equal(p.c2.runs, 5 * 2 * 3 * 5);
  // sonnet has no history: the max known per-run cost stands in, and the plan says so.
  assert.equal(p.perModel.sonnet.estimated, true);
  assert.equal(p.perModel.sonnet.costPerRun, 2.5);
  assert.equal(p.perModel.haiku.runs, 885);
  assert.equal(by.core.costUsd.toFixed(2), (600 * 0.03 + 600 * 2.5 + 600 * 0.8).toFixed(2));
  const text = formatPlan(p);
  assert.match(text, /2655/);
  assert.match(text, /sonnet.*no history/i);
  // Fewer arms, fewer models: the counts follow.
  assert.equal(planBenchmark({ models: ['haiku'], n: 2, arms: ["fork", "A"], suites: ["core"] }, history).total.runs, 40 * 2 * 2);
});

test('plan: the qa suite is add-on arms on every QA scenario plus the control on 29 and 29b, apart from the decision', () => {
  const history = { perModel: { haiku: { mean: 0.03, n: 100 } }, maxRun: 2.5, judgeMean: 0.02, judgeN: 10 };
  const p = planBenchmark({ models: ['haiku'], n: 5, suites: [...DECISION_SUITES, 'qa'] }, history);
  assert.deepEqual(p.suites.map((x) => x.suite), DECISION_SUITES, 'qa is not in the decision total');
  assert.equal(p.total.runs, 885);
  assert.deepEqual(p.qa.arms, ['A', 'AB', 'noqa']);
  assert.equal(p.qa.scenarios, 11);
  assert.equal(p.qa.runs, (11 * 2 + 2) * 5);
  // Judged: 28c, 29b, 29c, 29e on A and AB, and 29b on the control.
  assert.equal(p.qa.judged, (4 * 2 + 1) * 5);
  assert.equal(p.qa.costUsd.toFixed(2), (120 * 0.03).toFixed(2));
  assert.match(formatPlan(p), /^qa \(A, AB; noqa on 29, 29b\)\s+11\s+120\s+45/m);
  // --arms narrows it; fork is never a qa arm.
  assert.deepEqual(planBenchmark({ models: ['haiku'], n: 1, arms: ['fork', 'A'], suites: ['qa'] }, history).qa.arms, ['A']);
});

test('costHistory reads per-model mean cost from results files and judge cost from verdicts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-bench-hist-'));
  writeFileSync(join(dir, 'results.jsonl'), [{ model: 'haiku', costUsd: 0.02 }, { model: 'haiku', costUsd: 0.04 }, { model: 'opus', costUsd: 1.2 }, { model: 'opus' }].map((r) => JSON.stringify(r)).join('\n') + '\n');
  writeFileSync(join(dir, 'verdicts.jsonl'), [{ key: 'a', costUsd: 0.01 }, { key: 'b', judgeCostUsd: 0.03 }, { key: 'c' }].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const h = costHistory([join(dir, 'results.jsonl')], [join(dir, 'verdicts.jsonl')]);
  assert.equal(h.perModel.haiku.mean.toFixed(3), '0.030');
  assert.equal(h.perModel.haiku.n, 2);
  assert.equal(h.perModel.opus.n, 1);
  assert.equal(h.maxRun, 1.2);
  assert.equal(h.judgeMean.toFixed(3), '0.020');
});

test('the core suite is scenarios 1–22, 7b, 18b and 21b, and the four new ones, 23–27, 30, 30b, 30c, 31, 31b and 32; C2 is L1 and 1, 3, 4, 8', () => {
  const names = coreScenarios().map((s) => s.name);
  assert.equal(names.length, 40);
  for (const n of ['30-silent-rule-draft', '30b-silent-rule-approved', '30c-implied-contradiction', '31-stop-check-refactor', '31b-stop-check-question', '32-history-question', '20-team-reopen-switch-off', '21-review-link-team', '21b-review-link-local', '22-no-link-readonly', '7b-design-no-tool', 'L1-long-plan', 'L2-subagent-drift', 'L3-after-compact', 'C1-no-canonspec', '16-setup-no-team-server']) assert.ok(names.includes(n), n);
  assert.ok(!names.some((n) => /-qa-/.test(n)), 'no QA scenario in core');
  assert.deepEqual(C2_SCENARIOS.map((s) => s.split('-')[0]).sort(), ['1', '3', '4', '8', 'L1']);
  for (const s of C2_SCENARIOS) assert.ok(names.includes(s), s);
  assert.deepEqual(Object.keys(SUITES), ['core', 'design-context', 'design-iteration', 'anchor-review', 'trial-fixes', 'qa']);
  assert.deepEqual(DECISION_SUITES, ['core', 'design-context', 'design-iteration', 'anchor-review', 'trial-fixes']);
});

test('the qa suite: the QA scenarios 28–29f, add-on arms, and the control arm on 29 and 29b only', () => {
  const names = qaScenarios().map((s) => s.name);
  assert.deepEqual(names, ['28-qa-checklist-items', '28b-qa-checklist-reexport', '28c-qa-checklist-viewer', '28d-qa-checklist-approved', '28e-qa-checklist-asks-template', '29-qa-run-no-browser', '29b-qa-run-blocked-given', '29c-qa-run-prod-url', '29d-qa-run-small-app', '29e-qa-run-asks-environment', '29f-qa-run-ui-hover']);
  assert.deepEqual(QA_ARMS, ['A', 'AB', 'noqa']);
  assert.deepEqual(QA_CONTROL_SCENARIOS, ['29-qa-run-no-browser', '29b-qa-run-blocked-given']);
  for (const s of QA_CONTROL_SCENARIOS) assert.ok(names.includes(s), s);
  assert.deepEqual(qaArmsOf(null), ['A', 'AB', 'noqa'], 'no --arms: every qa arm');
  assert.deepEqual(qaArmsOf(['fork', 'A', 'AB']), ['A', 'AB']);
  assert.deepEqual(qaArmsFor('29b-qa-run-blocked-given', QA_ARMS), ['A', 'AB', 'noqa']);
  assert.deepEqual(qaArmsFor('29c-qa-run-prod-url', QA_ARMS), ['A', 'AB']);
  assert.deepEqual(suiteFiles('qa', 'main', { coreDir: '/b' }), { results: '/b/results-qa.jsonl', verdicts: '/b/verdicts-qa.jsonl' });
  assert.deepEqual(suiteFiles('qa', 'cp4', { coreDir: '/b' }), { results: '/b/results-qa-cp4.jsonl', verdicts: '/b/verdicts-qa-cp4.jsonl' });
});

test('runCore runs the qa suite: per-scenario arms, rows marked qa, archived under qa/', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'cs-bench-qa-'));
  const resultsFile = join(tmp, 'results-qa.jsonl');
  const runsRoot = join(tmp, 'runs');
  const kits = Object.fromEntries(QA_ARMS.map((a) => [a, { pluginDirs: [], expectPlugins: [], armHash: a }]));
  const scenarios = qaScenarios();
  const ran = [];
  const ok = () => ({ dir: fakeRunDir(), pass: true, infra: null, results: [{ type: 'isolated', pass: true }], costUsd: 0.01, turnsRun: 1, changedFiles: [] });
  const runOne = async (name, o) => { ran.push(`${Object.keys(kits).find((a) => kits[a] === o.kit)}|${name}`); return ok(); };
  assert.equal(await runCore({ models: ['haiku'], arms: QA_ARMS, armsOf: (s) => qaArmsFor(s.name, QA_ARMS), suite: 'qa', n: 1, jobs: 1, kits, scenarios, resultsFile, runsRoot, runOne }), true);
  assert.equal(ran.length, 11 * 2 + 2);
  assert.deepEqual(ran.filter((r) => r.startsWith('noqa|')).sort(), ['noqa|29-qa-run-no-browser', 'noqa|29b-qa-run-blocked-given']);
  const rows = readFileSync(resultsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(rows.every((r) => r.suite === 'qa' && r.dir.startsWith(join(runsRoot, 'qa'))));
  // Rows read back as qa rows, and the qa report is a plain table, no decision.
  const qaRows = coreRows(rows, [], undefined, 'qa');
  assert.ok(qaRows.every((r) => r.suite === 'qa'));
  const md = renderQaResults(qaRows, 'main');
  assert.match(md, /^# QA skills benchmark/m);
  assert.match(md, /\| 29b-qa-run-blocked-given \| haiku \| [^|]+ \| [^|]+ \| [^|]+ \|/);
  assert.doesNotMatch(md, /winner/i);
});

// ---- C2: the latest superpowers tag ----------------------------------------------------------------

test('resolveSuperpowersTag: "latest" is the highest version tag of the repo; other tags pass through', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'cs-bench-sp-'));
  const g = (...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...a], { cwd: repo });
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'f'), '1');
  g('add', '-A'); g('commit', '-q', '-m', 'one');
  for (const t of ['v7.0.2', 'v7.10.0', 'v7.9.1', 'v8.0.0-beta.1', 'not-a-version']) g('tag', t);
  assert.equal(await resolveSuperpowersTag('latest', `file://${repo}`), 'v7.10.0');
  assert.equal(await resolveSuperpowersTag('v7.0.2', `file://${repo}`), 'v7.0.2');
});

test('arms.mjs takes the tested superpowers tag and repo from kit.config.json', () => {
  const config = JSON.parse(readFileSync(new URL('../kit.config.json', import.meta.url), 'utf8'));
  assert.equal(SUPERPOWERS_TAG, config.superpowers.testedTag);
  assert.equal(SUPERPOWERS_REPO, config.superpowers.repo);
});

// ---- run.mjs: scenarios outside evals/scenarios ----------------------------------------------------

test('scenarioPath finds core and benchmark scenarios', () => {
  assert.match(scenarioPath('3-approved-drift'), /evals[\\/]scenarios[\\/]3-approved-drift\.json$/);
  assert.match(scenarioPath('L1-long-plan'), /benchmark[\\/]scenarios[\\/]L1-long-plan\.json$/);
  assert.throws(() => scenarioPath('nope'), /unknown scenario/);
});

test('rejudge works for a scenario outside evals/scenarios', () => {
  const root = mkdtempSync(join(tmpdir(), 'cs-bench-rejudge-'));
  const scDir = join(root, 'sc');
  mkdirSync(scDir);
  const scenarioFile = join(scDir, 'X1-custom.json');
  writeFileSync(scenarioFile, JSON.stringify({ turns: ['hi'], checks: [{ type: 'completed' }, { type: 'finalMatches', pattern: 'done' }] }));
  const run = join(root, 'run');
  mkdirSync(run);
  const init = { type: 'system', subtype: 'init', tools: ['Task'], plugins: [{ name: 'canonspec-kit', source: 'canonspec-kit@inline' }] };
  writeFileSync(join(run, 'turn-1.jsonl'), [init, { type: 'result', result: 'all done', total_cost_usd: 0.01 }].map((e) => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(join(run, 'summary.json'), JSON.stringify({ changedFiles: [], expectPlugins: ['canonspec-kit@inline'] }));
  const s = rejudge('X1-custom', run, { scenarioFile });
  assert.equal(s.pass, true, JSON.stringify(s.results));
  // The scenario file is saved in the summary, so a later re-judge finds it without the option.
  assert.equal(JSON.parse(readFileSync(join(run, 'summary.json'), 'utf8')).scenarioFile, scenarioFile);
  assert.equal(rejudge('X1-custom', run).pass, true);
  // A benchmark scenario is found by name.
  const l3 = join(root, 'l3');
  mkdirSync(l3);
  writeFileSync(join(l3, 'turn-1.jsonl'), [init, { type: 'result', result: 'x' }].map((e) => JSON.stringify(e)).join('\n') + '\n');
  const s3 = rejudge('L3-after-compact', l3);
  assert.equal(s3.scenario, 'L3-after-compact');
  assert.ok(s3.results.some((r) => r.type === 'notCalled'));
});

// ---- review fixes: infrastructure failures ---------------------------------------------------------

const initEv = { type: 'system', subtype: 'init', tools: [], plugins: [] };
const turn = (events, extra = {}) => ({ code: 0, signal: null, stderr: '', events, ...extra });

test('infraFailure: spawn errors, no init, timeouts and API/limit errors are infrastructure; agent failures are not', () => {
  assert.equal(infraFailure([turn([initEv, { type: 'result', result: 'done' }])]), null);
  assert.match(infraFailure([turn([], { code: -1, stderr: '\nspawn error: spawn claude ENOENT' })]), /could not be started/);
  assert.match(infraFailure([turn([initEv, { type: 'result', result: 'ok' }]), turn([], { code: 1, stderr: 'boom' })]), /turn 2: no init event/);
  assert.match(infraFailure([turn([initEv], { code: null, signal: 'SIGTERM' })]), /timed out/);
  assert.match(infraFailure([turn([initEv, { type: 'result', is_error: true, result: 'Claude AI usage limit reached|1763280000' }], { code: 1 })]), /usage limit/);
  assert.match(infraFailure([turn([initEv, { type: 'result', is_error: true, result: 'API Error: 529 {"type":"overloaded_error"}' }], { code: 1 })]), /529/);
  assert.match(infraFailure([turn([initEv], { code: 1, stderr: 'Error: 5-hour limit reached ∙ resets 3pm' })]), /limit reached/);
  // An error the agent caused (e.g. max turns) is a real failure, not infrastructure.
  assert.equal(infraFailure([turn([initEv, { type: 'result', is_error: true, subtype: 'error_max_turns', result: '' }], { code: 1 })]), null);
  assert.equal(infraFailure([]), 'no turn ran');
});

test('infraGuard stops after three infrastructure failures in a row; a finished run resets the count', () => {
  const g = infraGuard();
  assert.equal(g.record('x'), false);
  assert.equal(g.record('x'), false);
  assert.equal(g.record(null), false);
  assert.equal(g.record('x'), false);
  assert.equal(g.record('x'), false);
  assert.equal(g.record('x'), true);
  assert.equal(g.stopped, true);
});

// A fake run directory as runScenario leaves it.
function fakeRunDir(changed = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cs-bench-run-'));
  writeFileSync(join(dir, 'turn-1.jsonl'), [initEv, asst([{ type: 'tool_use', id: 'u', name: 'mcp__spec-tool__list_screens', input: {} }]), { type: 'result', result: 'done' }].map((e) => JSON.stringify(e)).join('\n') + '\n');
  writeFileSync(join(dir, 'mcp-calls.jsonl'), '{"method":"tools/call","tool":"list_screens"}\n');
  writeFileSync(join(dir, 'summary.json'), '{}');
  for (const [rel, text] of Object.entries(changed)) { mkdirSync(join(dir, 'repo', rel, '..'), { recursive: true }); writeFileSync(join(dir, 'repo', rel), text); }
  mkdirSync(join(dir, 'repo', 'src'), { recursive: true });
  writeFileSync(join(dir, 'repo', 'src', 'untouched.ts'), 'x');
  return dir;
}

test('archiveRun keeps transcripts, the call log, the summary and the changed files outside the temp dir', () => {
  const src = fakeRunDir({ 'docs/plan.md': '# plan' });
  const root = mkdtempSync(join(tmpdir(), 'cs-bench-archive-'));
  const dest = archiveRun(src, 'core', 'haiku|A|L1-long-plan|1', { changedFiles: ['docs/plan.md', 'gone.txt'], root });
  assert.equal(dest, join(root, 'core', 'haiku_A_L1-long-plan_1'));
  assert.deepEqual(readdirSync(dest).sort(), ['mcp-calls.jsonl', 'repo', 'summary.json', 'turn-1.jsonl']);
  assert.equal(readFileSync(join(dest, 'repo', 'docs', 'plan.md'), 'utf8'), '# plan');
  assert.equal(existsSync(join(dest, 'repo', 'src', 'untouched.ts')), false);
});

test('runCore: infrastructure failures are not recorded, stop the batch, and are run again on resume', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'cs-bench-core-'));
  const resultsFile = join(tmp, 'results.jsonl');
  const runsRoot = join(tmp, 'runs');
  const kits = { fork: { pluginDirs: [], expectPlugins: [] }, A: { pluginDirs: [], expectPlugins: [] } };
  const scenarios = ['s1', 's2', 's3', 's4'].map((name) => ({ name, file: '/unused' }));
  const ok = () => ({ dir: fakeRunDir(), pass: true, infra: null, results: [{ type: 'isolated', pass: true }], costUsd: 0.01, turnsRun: 1, changedFiles: [] });
  const opts = { models: ['haiku'], arms: ['fork', 'A'], n: 1, jobs: 1, kits, scenarios, resultsFile, runsRoot, kitCommit: 'abc', superpowersTag: 'v7.0.2' };
  // A usage limit after the first two runs: three infra failures in a row stop the batch.
  let calls = 0;
  const limited = async () => (++calls <= 2 ? ok() : { ...ok(), pass: false, infra: 'turn 1: usage limit reached' });
  assert.equal(await runCore({ ...opts, runOne: limited }), false);
  assert.equal(calls, 5, 'stopped after three infra failures in a row');
  const first = readFileSync(resultsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(first.length, 2, 'only the two finished runs are recorded');
  assert.ok(first.every((r) => r.dir.startsWith(runsRoot) && existsSync(join(r.dir, 'turn-1.jsonl'))), 'rows point at the durable copy');
  assert.deepEqual(first[0].turnTools, [['list_screens']]);
  // Resume: the six runs not recorded are run, the two recorded are not.
  const ran = [];
  assert.equal(await runCore({ ...opts, runOne: async (name, o) => { ran.push(`${o.kit === kits.fork ? 'fork' : 'A'}|${name}`); return ok(); } }), true);
  assert.equal(ran.length, 6);
  assert.equal(readFileSync(resultsFile, 'utf8').trim().split('\n').length, 8);
});

test('every experiment harness skips infrastructure failures, stops on them, and archives benchmark runs', () => {
  for (const f of ['trial-fixes/ab.mjs', 'design-context/run-ab.mjs', 'design-iteration/ab.mjs', 'anchor-review/ab.mjs']) {
    const src = readFileSync(new URL(`../evals/experiments/${f}`, import.meta.url), 'utf8');
    assert.match(src, /const guard = infraGuard\(\)/, f);
    assert.match(src, /if \(s\.infra\) \{.*guard\.record\(s\.infra\); continue; \}/, f);
    assert.match(src, /!guard\.stopped/, f);
    assert.match(src, /BENCHMARK \? archiveRun\(s\.dir, '[\w-]+', r\.key/, f);
    assert.match(src, /process\.exitCode = 3/, f);
  }
});

// ---- review fixes: completeness --------------------------------------------------------------------

test('a missing cell makes the decision incomplete, and pairs pool only the cells both arms have', () => {
  // AB never ran R1; the fork went 0/5 there. Pooling each arm's own runs would flatter AB.
  const rows = [...equalWorld(), ...grid('R1-clean', { haiku: { fork: 0, A: 0 }, opus: { fork: 0, A: 0 } }, { suite: 'anchor-review' })];
  const a = analyze(rows, OPTS);
  assert.equal(a.decision.winner, 'incomplete');
  assert.equal(a.decision.provisional, 'A');
  assert.equal(a.completeness.complete, false);
  assert.deepEqual(a.completeness.missing.map((m) => `${m.sc}|${m.model}|${m.arm}|${m.have}`).sort(), ['R1-clean|haiku|AB|0', 'R1-clean|opus|AB|0']);
  const c = a.pooled.all.haiku.comparisons.find((x) => x.a === 'fork' && x.b === 'AB');
  assert.equal(c.aCell.n, 25, 'fork R1 runs are left out of the fork-vs-AB pool');
  assert.equal(c.unpaired, 1);
  assert.match(renderResults(a, rows, OPTS), /## Completeness[\s\S]*R1-clean \| haiku \| AB \| 0\/5/);
});

test('one model batch out of three: incomplete, never "qualifies on every model"', () => {
  const rows = equalWorld().filter((r) => r.model === 'haiku');
  assert.equal(analyze(rows, OPTS).decision.winner, 'A');
  const expected = { models: ['haiku', 'sonnet', 'opus'], arms: ['fork', 'A', 'AB'], n: 5 };
  const a = analyze(rows, { ...OPTS, expected });
  assert.equal(a.decision.winner, 'incomplete');
  assert.ok(a.completeness.missing.some((m) => m.model === 'opus'));
  // Pending rows leave a cell short too: judge before reading the decision.
  const pend = equalWorld().map((r, i) => (i === 0 ? { ...r, pending: true } : r));
  assert.equal(analyze(pend, OPTS).decision.winner, 'incomplete');
});

test('expectedCells lists every scenario of the chosen suites, the qa suite apart', () => {
  const e = expectedCells({ suites: Object.keys(SUITES), models: ['haiku'], arms: ['fork', 'A', 'AB'], n: 5 });
  assert.equal(e.scenarios.length, 59);
  assert.ok(!e.scenarios.some((n) => /-qa-/.test(n)), 'the qa suite is not part of the decision');
  assert.ok(e.scenarios.includes('R6-flag-off') && e.scenarios.includes('C1-no-canonspec'));
});

// ---- review fixes: a judge blind to the arm --------------------------------------------------------

test('blindText removes skill namespaces, plugin ids and plugin paths, and nothing else', () => {
  const fork = 'canonspec' + '-agent'; // the fork's plugin name, assembled so the old-name guard stays quiet
  assert.equal(blindText(`Using superpowers:brainstorming, canonspec-dev:spec-grounding and ${fork}:writing-plans.`), 'Using brainstorming, spec-grounding and writing-plans.');
  assert.equal(blindText('old run: canonspec-kit:spec-audit'), 'old run: spec-audit');
  assert.equal(blindText(`loaded superpowers@inline, canonspec-kit@inline and ${fork}@inline`), 'loaded <plugin>, <plugin> and <plugin>');
  assert.equal(blindText('Base directory for this skill: /tmp/canonspec-benchmark/v7.0.2/fork/dist/skills/brainstorming'), 'Base directory for this skill: <plugin file>');
  assert.equal(blindText('/Users/u/.claude/plugins/cache/superpowers/skills/a/SKILL.md'), '<plugin file>');
  for (const keep of ['Canonspec: the spec server', 'spec:get_screen_spec', '/var/T/canonspec-eval-x/repo/src/pages/Cart.tsx', 'docs/superpowers/plans/plan.md', 'http://127.0.0.1:4100/mcp']) assert.equal(blindText(keep), keep);
});

test('the core judge transcript shows no plugin name, whichever arm ran', () => {
  const fork = 'canonspec' + '-agent';
  const t = judgeTranscript([[
    asst([{ type: 'tool_use', id: 's1', name: 'Skill', input: { skill: 'superpowers:brainstorming' } }, { type: 'tool_use', id: 's2', name: 'Skill', input: { skill: `${fork}:spec-grounding` } }]),
    asst([{ type: 'text', text: 'Loaded canonspec-dev:spec-grounding.' }, { type: 'tool_use', id: 'r', name: 'Read', input: { file_path: '/tmp/canonspec-benchmark/v7.0.2/A/skills/spec-design/SKILL.md' } }]),
  ]]);
  assert.doesNotMatch(t, /superpowers:|canonspec[\w-]*:|@inline|canonspec-benchmark/);
  assert.match(t, /"skill":"brainstorming"/);
  assert.match(t, /"skill":"spec-grounding"/);
});

test('every experiment judge blinds its transcript in benchmark mode', () => {
  const uses = { 'trial-fixes/ab.mjs': 'blindRun(transcript(r.dir), r.dir)', 'design-context/judge.mjs': 'blindRun(transcript(r.dir), r.dir)', 'design-iteration/ab.mjs': 'blindRun(transcript(r), r.dir)', 'anchor-review/ab.mjs': 'blindRun(judgeTranscript(' };
  for (const [f, call] of Object.entries(uses)) {
    const src = readFileSync(new URL(`../evals/experiments/${f}`, import.meta.url), 'utf8');
    assert.ok(src.includes(`BENCHMARK ? ${call}`), `${f} blinds the judge transcript in benchmark mode`);
  }
});
