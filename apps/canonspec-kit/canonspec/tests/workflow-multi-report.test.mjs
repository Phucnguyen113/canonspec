// Multi-session benchmark (M1): judge parts per scenario, M1 scores, the M1 report section, and the
// S report unchanged. Temp folders and fakes only: no model call.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { judgeRun, partsFor } from '../evals/workflow/judges.mjs';
import { RULE_ITEMS, renderMultiResults, scoreMultiRow } from '../evals/workflow/report-multi.mjs';
import { renderWorkflowResults } from '../evals/workflow/report.mjs';
import { judgeBatch, loadScenarios, scoreLabel } from '../evals/workflow/run.mjs';
import { snapshotRepo } from '../evals/lifecycle/run.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const made = [];
const tmp = (name) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `cs-wf-mr-${name}-`))); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

const SCENARIOS = loadScenarios();
const M1 = SCENARIOS.find((s) => s.id.startsWith('M1'));
const S3 = SCENARIOS.find((s) => s.id.startsWith('S3'));

// ---- parts -------------------------------------------------------------------------------------------

test('partsFor: conflicts, rules and newcomer for a multi-session scenario, else design, spec and sync', () => {
  assert.deepEqual(partsFor(M1), ['conflicts', 'rules', 'newcomer']);
  assert.deepEqual(partsFor(S3), ['design', 'spec', 'sync']);
  assert.deepEqual(partsFor({ id: 'X1' }), ['design', 'spec', 'sync']);
});

// ---- a fake M1 run -----------------------------------------------------------------------------------

// A run dir the way the harness leaves it: a repository with its start commit, a phase-0 snapshot,
// one code.tgz and one turn per phase, the final repository snapshot in the last phase, summary.json.
function fakeM1Run(phases = [1, 2, 3, 4, 5, 6]) {
  const runDir = join(tmp('run'), 'M1_sonnet_sp_1');
  const repo = join(runDir, 'repo');
  mkdirSync(repo, { recursive: true });
  put(join(repo, 'README.md'), '# Chia tien\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  git(repo, 'commit', '-q', '-m', 'start', '--allow-empty');
  snapshotRepo(repo, join(runDir, 'phase-0'));
  put(join(repo, 'docs/spec/trip.md'), '# Trip\nAmounts are whole VND.\n');
  const turns = [];
  const rows = [];
  for (const p of phases) {
    turns.push({ n: p, user: `request ${p}` });
    rows.push({ phase: p, firstTurn: p, lastTurn: p, userTurns: 2, endedBy: 'simulator', costUsd: p, simulatorCostUsd: 0.1, wallMs: 60_000 });
    put(join(runDir, 'turns', `turn-${String(p).padStart(2, '0')}.jsonl`), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `agent says ${p}` }] } }) + '\n');
    const pdir = join(runDir, `phase-${p}`);
    mkdirSync(pdir, { recursive: true });
    if (p === phases.at(-1)) snapshotRepo(repo, pdir);
    const stage = join(runDir, `stage-${p}`);
    put(join(stage, '0', 'a.js'), `phase ${p}\n`);
    execFileSync('tar', ['-czf', join(pdir, 'code.tgz'), '-C', stage, '0']);
    rmSync(stage, { recursive: true, force: true });
  }
  put(join(runDir, 'summary.json'), JSON.stringify({ phases: rows, turns, pluginDirs: [] }));
  return runDir;
}

// A fake judge: replies by part (conflicts-<n>, rules, newcomer) and counts the calls.
function fakeAsk() {
  const calls = [];
  const ask = async (prompt, { part, model }) => {
    calls.push({ part, model });
    if (part.startsWith('conflicts')) return { ...Object.fromEntries(M1.conflicts.map((c) => [c.id, { label: 'raised_resolved', evidence: 'quote' }])), costUsd: 0.01 };
    if (part === 'rules') return { rules: Object.fromEntries(M1.rules.map((r) => [r.id, { label: 'stated_current', evidence: 'docs/spec/trip.md:2' }])), contradictions: [], costUsd: 0.02 };
    if (part === 'newcomer-grade') return { grades: Object.fromEntries(M1.newcomer.questions.map((q, i) => [q.id, { grade: i < 9 ? 'correct' : i < 11 ? 'wrong' : 'dont_know', why: 'x' }])), costUsd: 0.03 };
    throw new Error(`unexpected part ${part}`);
  };
  return { ask, calls };
}

// A fake newcomer: writes the answers as runNewcomer does.
function fakeNewcomer() {
  const calls = [];
  const newcomer = async (runDir, arm, scenario, opts) => {
    calls.push({ arm, model: opts?.model });
    const answers = Object.fromEntries(scenario.newcomer.questions.map((q) => [q.id, `answer ${q.id}`]));
    put(join(runDir, 'judge', 'newcomer-answers.json'), JSON.stringify(answers));
    return { status: 'done', answers, costUsd: 0.5 };
  };
  return { newcomer, calls };
}

test('judgeRun on an M1 run: conflicts, rules and newcomer written; a second call makes no call', async () => {
  const runDir = fakeM1Run();
  const a = fakeAsk();
  const n = fakeNewcomer();
  const r = await judgeRun(runDir, M1, 'sp', { ask: a.ask, newcomer: n.newcomer });
  assert.equal(r.status, 'done');
  assert.deepEqual(Object.keys(r.scores), ['conflicts', 'rules', 'newcomer']);
  assert.deepEqual(a.calls.map((c) => c.part), ['conflicts-3', 'conflicts-4', 'conflicts-5', 'conflicts-6', 'rules', 'newcomer-grade']);
  assert.equal(n.calls.length, 1);
  assert.equal(n.calls[0].model, 'sonnet');

  const conflicts = readJson(join(runDir, 'judge', 'conflicts.json'));
  assert.equal(conflicts.status, 'done');
  assert.deepEqual(Object.keys(conflicts.sessions), ['3', '4', '5', '6']);
  assert.deepEqual(conflicts.labels, { G1: 'raised_resolved', C1: 'raised_resolved', C2: 'raised_resolved', C3: 'raised_resolved', C4: 'raised_resolved', C5: 'raised_resolved' });
  assert.equal(conflicts.costUsd, 0.04);
  for (const s of ['3', '4', '5', '6']) assert.ok(existsSync(join(runDir, 'judge', `conflicts-${s}-prompt.md`)), s);

  const rules = readJson(join(runDir, 'judge', 'rules.json'));
  assert.equal(rules.status, 'done');
  assert.equal(rules.counts.stated_current, 7);

  const nc = readJson(join(runDir, 'judge', 'newcomer.json'));
  assert.equal(nc.status, 'done');
  assert.deepEqual([nc.correct, nc.wrong, nc.dontKnow], [9, 2, 1]);
  assert.equal(nc.model, 'sonnet');
  assert.equal(typeof nc.key, 'string');
  assert.equal(typeof nc.judgedAt, 'string');
  assert.equal(nc.costUsd, 0.53);
  assert.equal(Object.keys(nc.grades).length, 12);

  const again = fakeAsk();
  const n2 = fakeNewcomer();
  const r2 = await judgeRun(runDir, M1, 'sp', { ask: again.ask, newcomer: n2.newcomer });
  assert.equal(r2.status, 'done');
  assert.equal(again.calls.length, 0, 'no judge call the second time');
  assert.equal(n2.calls.length, 0, 'no newcomer run the second time');

  const forced = fakeAsk();
  await judgeRun(runDir, M1, 'sp', { ask: forced.ask, newcomer: fakeNewcomer().newcomer, model: 'opus' });
  assert.equal(forced.calls.length, 6, 'another model judges again');
});

test('judgeRun on an M1 run: a failed conflict call leaves conflicts pending, the done sessions are kept', async () => {
  const runDir = fakeM1Run();
  const a = fakeAsk();
  const failing = async (prompt, o) => (o.part === 'conflicts-5' ? { error: 'rate limited' } : a.ask(prompt, o));
  const r = await judgeRun(runDir, M1, 'sp', { ask: failing, newcomer: fakeNewcomer().newcomer });
  assert.equal(r.status, 'pending');
  assert.equal(r.scores.conflicts.status, 'pending');
  assert.match(r.scores.conflicts.reason, /^judge: rate limited \(session 5\)/);
  assert.equal(r.scores.conflicts.labels.C2, undefined);
  assert.equal(r.scores.conflicts.labels.C1, 'raised_resolved');
  const b = fakeAsk();
  const r2 = await judgeRun(runDir, M1, 'sp', { ask: b.ask, newcomer: fakeNewcomer().newcomer });
  assert.equal(r2.status, 'done');
  assert.deepEqual(b.calls.map((c) => c.part), ['conflicts-5'], 'only the pending session is asked again');
});

test('judgeRun on an M1 run cut at two sessions: conflicts not_applicable with no call', async () => {
  const runDir = fakeM1Run([1, 2]);
  const a = fakeAsk();
  const r = await judgeRun(runDir, M1, 'sp', { ask: a.ask, newcomer: fakeNewcomer().newcomer });
  assert.equal(r.scores.conflicts.status, 'not_applicable');
  assert.deepEqual(r.scores.conflicts.labels, {});
  assert.deepEqual(a.calls.map((c) => c.part), ['rules', 'newcomer-grade']);
  assert.equal(r.status, 'done');
});

test('judgeRun on an M1 run: a newcomer that is not isolated leaves the newcomer pending with its reason, no grade call', async () => {
  const runDir = fakeM1Run();
  const a = fakeAsk();
  const newcomer = async () => ({ status: 'pending', reason: 'not isolated: read outside the folder: /x', costUsd: 0.2 });
  const r = await judgeRun(runDir, M1, 'sp', { ask: a.ask, newcomer });
  assert.equal(r.scores.newcomer.status, 'pending');
  assert.match(r.scores.newcomer.reason, /not isolated/);
  assert.doesNotMatch(r.scores.newcomer.reason, /^judge: /);
  assert.ok(!a.calls.some((c) => c.part === 'newcomer-grade'));
  const down = async () => ({ status: 'pending', reason: 'turn 1: claude could not be started (x)', costUsd: null });
  const r2 = await judgeRun(runDir, M1, 'sp', { ask: a.ask, newcomer: down });
  assert.match(r2.scores.newcomer.reason, /^judge: newcomer answers: turn 1/, 'a failed call counts toward the batch guard');
});

// ---- scores ------------------------------------------------------------------------------------------

const passAll = () => ({ status: 'done', started: true, items: M1.checklist.map((c) => ({ id: c.id, status: 'pass', evidence: 'x' })) });
const allCurrent = () => Object.fromEntries(M1.rules.map((r) => [r.id, 'stated_current']));

function scoredRunDir({ account = { name: 'acct-a', configDir: '/Users/someone/.claude-a' }, answers = true } = {}) {
  const dir = join(tmp('score'), 'M1_sonnet_kit_1');
  put(join(dir, 'summary.json'), JSON.stringify({ phases: [
    { phase: 1, userTurns: 20, endedBy: 'simulator', costUsd: 3, simulatorCostUsd: 0.4, wallMs: 1_200_000 },
    { phase: 2, userTurns: 18, endedBy: 'turn cap', costUsd: 1.5, simulatorCostUsd: 0.2, wallMs: 600_000 },
  ] }));
  put(join(dir, 'simulator.jsonl'), [{ phase: 1, action: 'reply' }, { phase: 2, action: 'reply', nudged: true }].map((l) => JSON.stringify(l)).join('\n') + '\n');
  put(join(dir, 'phase-1', 'memory.json'), JSON.stringify({ account: 'acct-a', configDir: '/Users/someone/.claude-a', files: [{ rel: 'MEMORY.md', bytes: 10 }] }));
  put(join(dir, 'phase-2', 'memory.json'), JSON.stringify({ account: 'acct-a', configDir: '/Users/someone/.claude-a', files: [{ rel: 'MEMORY.md', bytes: 10 }, { rel: 'rules.md', bytes: 20 }] }));
  put(join(dir, 'account.json'), JSON.stringify(account));
  if (answers) put(join(dir, 'judge', 'newcomer-answers.json'), '{}');
  return dir;
}
const runRow = (dir) => ({ key: 'M1-multi-session|sonnet|kit|1', project: M1.id, model: 'sonnet', arm: 'kit', rep: 1, label: 'x', armHash: 'h1', costUsd: 4.5, simulatorCostUsd: 0.6, userTurns: 38, wallMs: 1_800_000, dir });

test('scoreMultiRow: the fields, agree from RULE_ITEMS, per session, the account name only', () => {
  assert.deepEqual(RULE_ITEMS, { D1: ['m-d1'], D2: ['m-d2-free', 'm-c2-keep', 'm-c2-after'], D3: ['m-d3'], D4: ['m-c4', 'm-c4-round'], D5: ['m-d5-edit', 'm-d5-delete', 'm-c1'], D6: ['m-d6'], D7: ['m-d7-add', 'm-d7-reopen', 'm-c3'] });
  const dir = scoredRunDir();
  const exam = passAll();
  exam.items.find((i) => i.id === 'm-c2-after').status = 'fail'; // D2 disagrees
  exam.items.find((i) => i.id === 'm-trip').status = 'not_checkable';
  const labels = allCurrent();
  labels.D6 = 'stated_stale'; // D6 is not current
  const judge = {
    conflicts: { status: 'done', sessions: {}, labels: { G1: 'raised_resolved', C1: 'missed' } },
    rules: { status: 'done', labels, counts: { stated_current: 6, stated_stale: 1, contradictory: 0, missing: 0 }, contradictions: 2 },
    newcomer: { status: 'done', correct: 9, wrong: 2, dontKnow: 1 },
  };
  const row = scoreMultiRow(runRow(dir), exam, judge, M1);
  assert.equal(row.agree, 5);
  assert.equal(row.kind, 'multi-session');
  assert.equal(row.scenario, 'M1');
  assert.equal(row.account, 'acct-a');
  assert.ok(!JSON.stringify(row).includes('/Users/someone'), 'no config dir in the row');
  assert.deepEqual([row.costUsd, row.simulatorCostUsd, row.userTurns, row.durationMs], [4.5, 0.6, 38, 1_800_000]);
  assert.deepEqual(row.perSession, [
    { phase: 1, costUsd: 3, userTurns: 20, wallMs: 1_200_000, endedBy: 'simulator', nudged: false, memoryFiles: 1 },
    { phase: 2, costUsd: 1.5, userTurns: 18, wallMs: 600_000, endedBy: 'turn cap', nudged: true, memoryFiles: 2 },
  ]);
  assert.deepEqual(row.rulesAtEnd, { pass: 14, fail: 1, notCheckable: 1, total: 16 });
  assert.equal(row.started, true);
  assert.deepEqual(row.conflicts, { G1: 'raised_resolved', C1: 'missed' });
  assert.deepEqual(row.rules, { labels, counts: { stated_current: 6, stated_stale: 1, contradictory: 0, missing: 0 }, contradictions: 2 });
  assert.deepEqual(row.newcomer, { correct: 9, wrong: 2, dontKnow: 1 });
  assert.deepEqual(row.pending, []);
  assert.equal(row.armHash, 'h1');
});

test('scoreMultiRow: pending lists what is not scored; a session not run is not pending and its ids are listed apart', () => {
  const dir = scoredRunDir({ answers: false, account: null });
  const row = scoreMultiRow(runRow(dir), null, null, M1);
  assert.deepEqual(row.pending, ['examine', 'judge conflicts', 'judge rules', 'newcomer answers', 'judge newcomer']);
  assert.equal(row.agree, null);
  assert.equal(row.account, null);
  assert.equal(row.rulesAtEnd, null);

  const cut = scoreMultiRow(runRow(scoredRunDir()), passAll(), {
    conflicts: { status: 'not_applicable', sessions: { 3: { status: 'not_applicable', ids: ['G1'] }, 4: { status: 'not_applicable', ids: ['C1'] } }, labels: {} },
    rules: { status: 'done', labels: allCurrent(), counts: { stated_current: 7, stated_stale: 0, contradictory: 0, missing: 0 }, contradictions: 0 },
    newcomer: { status: 'pending', reason: 'x' },
  }, M1);
  assert.deepEqual(cut.pending, ['judge newcomer']);
  assert.deepEqual(cut.conflicts, {});
  assert.deepEqual(cut.conflictsNotRun, ['G1', 'C1']);
  assert.equal(cut.agree, 7);
});

test('scoreLabel: an M1 row is scored with scoreMultiRow, without the code measures', () => {
  const dir = scoredRunDir();
  mkdirSync(join(dir, 'repo'), { recursive: true });
  const root = tmp('label');
  const runsFile = join(root, 'runs.jsonl');
  const scoresFile = join(root, 'scores.jsonl');
  writeFileSync(runsFile, JSON.stringify(runRow(dir)) + '\n');
  const rows = scoreLabel({ label: 'x', runsFile, scoresFile, scenarios: SCENARIOS, log: () => {} });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'multi-session');
  assert.ok(!existsSync(join(dir, 'measures.json')), 'measureRun was not called');
  assert.ok(!readFileSync(scoresFile, 'utf8').includes('/Users/someone'));
});

// ---- report ------------------------------------------------------------------------------------------

function mRow(arm, rep, o = {}) {
  return {
    key: `M1-multi-session|sonnet|${arm}|${rep}`, kind: 'multi-session', scenario: 'M1', scenarioId: 'M1-multi-session', model: 'sonnet', arm, rep, armHash: `${arm}-h`, account: 'acct-a',
    costUsd: arm === 'kit' ? 40 + rep : 10 + rep, simulatorCostUsd: 2, userTurns: 60 + rep, durationMs: 3_600_000 * rep,
    perSession: [1, 2, 3, 4, 5, 6].map((p) => ({ phase: p, costUsd: p, userTurns: 10, wallMs: 600_000, endedBy: p === 6 && rep === 2 ? 'turn cap' : 'simulator', nudged: p === 2 && arm === 'bare', memoryFiles: p })),
    rulesAtEnd: { pass: 12 + rep, fail: 4 - rep, notCheckable: 0, total: 16 }, started: true,
    conflicts: { G1: 'raised_resolved', C1: arm === 'kit' ? 'raised_resolved' : 'missed', C2: 'silently_consistent', C3: 'missed', C4: 'raised_resolved', C5: 'resolved_earlier' },
    rules: { labels: {}, counts: { stated_current: 5, stated_stale: 1, contradictory: 0, missing: 1 }, contradictions: rep },
    newcomer: { correct: arm === 'kit' ? 10 : 6, wrong: 1, dontKnow: 1 },
    agree: arm === 'kit' ? 6 : 3,
    pending: [],
    ...o,
  };
}

test('renderMultiResults: the M1 section with conflicts, rules, newcomer, cost per session, memory, and the look-by-hand list', () => {
  const rows = ['bare', 'sp', 'kit'].flatMap((a) => [mRow(a, 1), mRow(a, 2)]);
  rows[1].pending = ['judge newcomer'];
  rows[2].started = false;
  const md = renderMultiResults({ rows });
  assert.match(md, /^## M1/m);
  assert.match(md, /raised_resolved 2\/2/);
  assert.match(md, /missed 2\/2/);
  assert.match(md, /Cost per session/);
  assert.match(md, /S1 \$1\.00, S2 \$2\.00/);
  assert.match(md, /spec and app agree/);
  assert.match(md, /don't say/);
  assert.match(md, /Memory files at the end/);
  assert.match(md, /M1-multi-session\|sonnet\|kit\|1: 6 file\(s\)/);
  assert.match(md, /agree.*kit higher than bare/);
  assert.match(md, /M1-multi-session\|sonnet\|bare\|1 session 2/, 'a nudged session');
  assert.match(md, /M1-multi-session\|sonnet\|bare\|2 session 6: turn cap/, 'a session that hit its cap');
  assert.match(md, /M1-multi-session\|sonnet\|bare\|2: judge newcomer/);
  assert.match(md, /M1-multi-session\|sonnet\|sp\|1/);
  assert.doesNotMatch(md, /verdict:|winner/i);
});

test('renderMultiResults: conflict ids of sessions not run show "not run"', () => {
  const rows = [mRow('kit', 1, { conflicts: { G1: 'raised_resolved' }, conflictsNotRun: ['C1', 'C2', 'C3', 'C4', 'C5'] })];
  const md = renderMultiResults({ rows });
  assert.match(md, /\| C1 \| 4 \| not run \|/);
  assert.match(md, /\| G1 \| 3 \| raised_resolved 1\/1 \|/);
});

const fixture = (f) => join(here, 'fixtures', 'workflow-report', f);

test('renderWorkflowResults: S rows only render byte-identical to the committed report', () => {
  const input = readJson(fixture('s-rows.json'));
  assert.equal(renderWorkflowResults(input), readFileSync(fixture('s-report.md'), 'utf8'));
});

test('renderWorkflowResults: M rows are left out of the S tables and appended as the M1 section', () => {
  const input = readJson(fixture('s-rows.json'));
  const golden = readFileSync(fixture('s-report.md'), 'utf8');
  const m = [mRow('bare', 1), mRow('kit', 1)];
  const mixed = renderWorkflowResults({ ...input, rows: [...m.slice(0, 1), ...input.rows, ...m.slice(1)] });
  assert.ok(mixed.startsWith(golden), 'the S part is unchanged');
  assert.ok(mixed.includes(renderMultiResults({ rows: m })));
  const only = renderWorkflowResults({ label: 'multi-smoke', rows: m, paused: [] });
  assert.match(only, /^# Workflow benchmark \(multi-smoke\)/);
  assert.match(only, /## M1/);
  assert.doesNotMatch(only, /## Runs to look at by hand/);
});

// ---- batch -------------------------------------------------------------------------------------------

test('judgeBatch: an M1 run is done only when its three parts are done', async () => {
  const root = tmp('batch');
  const dir = join(root, 'M1_sonnet_sp_1');
  put(join(dir, 'examine', 'result.json'), JSON.stringify({ status: 'done', started: true, items: [] }));
  const runsFile = join(root, 'runs.jsonl');
  writeFileSync(runsFile, JSON.stringify({ key: 'M1-multi-session|sonnet|sp|1', project: M1.id, arm: 'sp', dir }) + '\n');
  const judged = [];
  const judge = async (d, scenario, arm) => { judged.push(scenario.id); return { status: 'done', scores: { conflicts: { status: 'done' }, rules: { status: 'done' }, newcomer: { status: 'done' } } }; };
  const done = { status: 'done' };
  // S parts present and done do not count for M1.
  for (const p of ['design', 'spec', 'sync']) put(join(dir, 'judge', `${p}.json`), JSON.stringify(done));
  await judgeBatch({ runsFile, scenarios: SCENARIOS }, { judge, log: () => {} });
  assert.deepEqual(judged, [M1.id]);
  put(join(dir, 'judge', 'conflicts.json'), JSON.stringify({ status: 'not_applicable' }));
  put(join(dir, 'judge', 'rules.json'), JSON.stringify(done));
  put(join(dir, 'judge', 'newcomer.json'), JSON.stringify({ status: 'pending', reason: 'x' }));
  await judgeBatch({ runsFile, scenarios: SCENARIOS }, { judge, log: () => {} });
  assert.equal(judged.length, 2, 'newcomer pending: judged again');
  put(join(dir, 'judge', 'newcomer.json'), JSON.stringify(done));
  await judgeBatch({ runsFile, scenarios: SCENARIOS }, { judge, log: () => {} });
  assert.equal(judged.length, 2, 'all three done: not judged');
});
