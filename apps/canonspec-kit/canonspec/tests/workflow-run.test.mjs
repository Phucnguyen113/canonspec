// Workflow benchmark runner, scores and report (workflow/run.mjs, workflow/report.mjs). Fake agent
// turns, a fake simulator, a fake server and fake exports only: nothing here starts a model or a
// Canonspec server. The fixture-test measure runs `node --test` on copies of the fixture app.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLifecycle } from '../evals/lifecycle/run.mjs';
import { exportOnce, fixtureTestsFor, formatWorkflowPlan, loadScenarios, measureRun, orderRuns, parseN, planWorkflow, runKey, runWorkflowBatch, scopeFilesFor, scoreRow, SPEC_EXPORT, SPEC_EXPORT_START, workflowPrepareStart } from '../evals/workflow/run.mjs';
import { consistentDirection, consistentDifferences, median, renderWorkflowResults, summarize } from '../evals/workflow/report.mjs';
import { FIXTURE_DIR } from '../evals/workflow/start.mjs';

const made = [];
const tmp = (name) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), `cs-wf-run-${name}-`))); made.push(dir); return dir; };
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8' });

const SCEN = Object.fromEntries(loadScenarios().map((s) => [s.id.split('-')[0], s]));

// ---- order and plan ----------------------------------------------------------------------------------

test('run order: S3, S1, S2; sonnet before opus; rep by rep with the arms in turn', () => {
  const runs = orderRuns({ scenarios: loadScenarios(), models: ['opus', 'sonnet'], arms: ['kit', 'bare', 'sp'], n: parseN(null) });
  assert.equal(runs.length, 48);
  const keys = runs.map((r) => `${r.scenario.id.split('-')[0]} ${r.model} ${r.rep} ${r.arm}`);
  assert.deepEqual(keys.slice(0, 7), ['S3 sonnet 1 bare', 'S3 sonnet 1 sp', 'S3 sonnet 1 kit', 'S3 sonnet 2 bare', 'S3 sonnet 2 sp', 'S3 sonnet 2 kit', 'S3 sonnet 3 bare']);
  assert.equal(keys[9], 'S3 opus 1 bare');
  assert.equal(keys[18], 'S1 sonnet 1 bare');
  assert.deepEqual(keys.slice(-3), ['S2 opus 2 bare', 'S2 opus 2 sp', 'S2 opus 2 kit']);
  // Stopped anywhere after a whole rep, every arm has the same number of runs.
  for (let cut = 3; cut <= 48; cut += 3) {
    const counts = ['bare', 'sp', 'kit'].map((a) => runs.slice(0, cut).filter((r) => r.arm === a).length);
    assert.ok(counts.every((c) => c === counts[0]), `cut ${cut}`);
  }
});

test('parseN and plan: the defaults are 48 runs; one number sets every scenario', () => {
  assert.deepEqual(parseN(null), { S1: 3, S2: 2, S3: 3 });
  assert.deepEqual(parseN('S2=1'), { S1: 3, S2: 1, S3: 3 });
  assert.deepEqual(parseN('1'), { S1: 1, S2: 1, S3: 1 });
  assert.throws(() => parseN('S2:1'), /bad --n/);
  const history = { perTurn: { opus: { agent: 2, simulator: 0.1, runs: 4 }, sonnet: { agent: 0.5, simulator: 0.1, runs: 2 } }, workflow: { 'S2-mvp|sonnet': { agent: 10, simulator: 1, runs: 2 } }, singleTurn: {} };
  const p = planWorkflow({ scenarios: loadScenarios(), models: ['opus', 'sonnet'], arms: ['bare', 'sp', 'kit'], n: parseN(null) }, history);
  assert.equal(p.count, 48);
  const s2sonnet = p.cells.find((c) => c.tag === 'S2' && c.model === 'sonnet');
  assert.equal(s2sonnet.low, 6 * 11);
  const s3opus = p.cells.find((c) => c.tag === 'S3' && c.model === 'opus');
  assert.equal(s3opus.low, 9 * 6 * 2.1);
  assert.equal(s3opus.high, 9 * 12 * 2.1);
  assert.equal(planWorkflow({ scenarios: loadScenarios(), models: ['haiku'], arms: ['bare'], n: parseN(null) }, { perTurn: {}, workflow: {}, singleTurn: {} }).total, null);
  assert.match(formatWorkflowPlan({ ...p, lifecycleRuns: 6, lifecycleFiles: ['/x/lifecycle-runs.jsonl'] }), /Cost history: 6 lifecycle run\(s\) from \/x\/lifecycle-runs\.jsonl[\s\S]*\nAgent \+ simulator ≈/);
});

test('plan without lifecycle history: a warning, and the total says the simulator is left out', () => {
  const p = planWorkflow({ scenarios: loadScenarios(), models: ['sonnet'], arms: ['bare'], n: parseN(null) }, { perTurn: {}, workflow: {}, singleTurn: { sonnet: { mean: 0.1, n: 5 } }, lifecycleRuns: 0, lifecycleFiles: [] });
  assert.equal(p.agentOnly, true);
  const text = formatWorkflowPlan(p);
  assert.match(text, /WARNING: no lifecycle run history found[\s\S]*--history/);
  assert.match(text, /agent only/);
  assert.match(text, /\nAgent \(simulator not included/);
  assert.doesNotMatch(text, /Agent \+ simulator/);
});

// ---- scoring -----------------------------------------------------------------------------------------

const runRow = (extra = {}) => ({ key: 'S3-update-screen|sonnet|kit|1', project: 'S3-update-screen', model: 'sonnet', arm: 'kit', rep: 1, label: 'test', armHash: 'h', costUsd: 3.5, simulatorCostUsd: 0.2, userTurns: 7, tokens: { input: 10, cacheRead: 1000, cacheWrite: 100, output: 50 }, durationMs: 60_000, wallMs: 90_000, timedOutTurns: [], infraRetries: 0, ...extra });
const exam = (statuses, extra = {}) => ({ status: 'done', started: true, startNote: 'npm start', items: Object.entries(statuses).map(([id, status]) => ({ id, status, evidence: '' })), ...extra });
const doneJudge = { design: { status: 'done', total: 6, max: 8 }, spec: { status: 'done', noSpec: false, counts: { clear: 3, vague: 1, missing: 0 } }, sync: { status: 'done', trueCount: 5, of: 7 } };

test('scoreRow: a finished run with not_checkable items, judged, measured', () => {
  const s = SCEN.S3;
  const st = Object.fromEntries(s.checklist.map((c) => [c.id, 'pass']));
  st['s3-f-window'] = 'fail';
  st['s3-f-cancel-ok'] = 'not_checkable';
  st['s3-r-staff'] = 'fail';
  const r = scoreRow(runRow(), exam(st), doneJudge, s, { fixtureTests: { pass: 30, fail: 3, total: 33 }, scopeFiles: 2, nudged: true });
  assert.equal(r.scenario, 'S3');
  assert.equal(r.finished, true);
  assert.deepEqual(r.features, { pass: 4, fail: 1, notCheckable: 1, total: 6 });
  assert.deepEqual(r.regressions, { pass: 3, fail: 1, notCheckable: 0, total: 4 });
  assert.deepEqual(r.notCheckable, ['s3-f-cancel-ok']);
  assert.equal(r.tokens.total, 1160);
  assert.equal(r.tokens.output, 50);
  assert.equal(r.durationMs, 90_000, 'time from the harness wall clock');
  assert.equal(r.design, 0.75);
  assert.deepEqual(r.spec, { clear: 3, vague: 1, missing: 0, none: false });
  assert.deepEqual(r.sync, { pass: 5, total: 7 });
  assert.deepEqual(r.fixtureTests, { pass: 30, fail: 3, total: 33 });
  assert.equal(r.scopeFiles, 2);
  assert.equal(r.nudged, true);
  assert.deepEqual(r.pending, []);
});

test('scoreRow: an app that did not start is unfinished, scores 0 on features, keeps its tokens', () => {
  const s = SCEN.S2;
  const st = Object.fromEntries(s.checklist.map((c) => [c.id, 'fail']));
  const judge = { design: { status: 'done', appStarted: false, total: 0, max: 8 }, spec: { status: 'done', noSpec: true }, sync: { status: 'not_applicable' } };
  const r = scoreRow(runRow({ key: 'S2-mvp|opus|bare|1', project: 'S2-mvp', arm: 'bare', wallMs: undefined }), exam(st, { started: false, startNote: 'no start script', manualReview: true }), judge, s);
  assert.equal(r.finished, false);
  assert.equal(r.appStarted, false);
  assert.equal(r.startNote, 'no start script');
  assert.equal(r.features.pass, 0);
  assert.equal(r.features.total, s.checklist.filter((c) => c.kind === 'feature').length);
  assert.equal(r.regressions, null, 'S2 has no regression items');
  assert.equal(r.tokens.total, 1160);
  assert.equal(r.costUsd, 3.5);
  assert.equal(r.durationMs, 60_000, 'result-event time when no wall clock was recorded');
  assert.equal(r.design, 0);
  assert.deepEqual(r.spec, { clear: 0, vague: 0, missing: 0, none: true });
  assert.equal(r.sync, null);
  assert.equal(r.fixtureTests, null);
  assert.deepEqual(r.pending, []);
});

test('scoreRow: a run started but with no feature passing is unfinished; one not examined is pending', () => {
  const s = SCEN.S1;
  const st = Object.fromEntries(s.checklist.map((c) => [c.id, c.kind === 'feature' ? 'fail' : 'pass']));
  assert.equal(scoreRow(runRow(), exam(st), doneJudge, s).finished, false);
  const r = scoreRow(runRow(), null, null, s);
  assert.equal(r.finished, false);
  assert.equal(r.features, null);
  assert.deepEqual(r.pending, ['examine', 'judge design', 'judge spec', 'judge sync', 'fixture tests', 'scope']);
  // A failed measurement or dependencies that could not be installed are named too.
  const failed = scoreRow(runRow(), null, null, s, { error: 'git failed' });
  assert.equal(failed.measureError, 'git failed');
  assert.deepEqual(scoreRow(runRow(), null, null, s, { depsMissing: true, depsError: 'offline', scopeFiles: 0 }).pending.slice(-1), ['fixture tests (dependencies missing)']);
  assert.equal(r.tokens.total, 1160);
});

// ---- report math -------------------------------------------------------------------------------------

test('median and range', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), null);
  assert.deepEqual(summarize([5, null, 1, 3, undefined]), { median: 3, min: 1, max: 5, n: 3 });
  assert.equal(summarize([null]), null);
});

test('consistent: only when every pairing of the two arms\' runs agrees', () => {
  assert.equal(consistentDirection([1, 2, 3], [4, 5, 6]), 'lower');
  assert.equal(consistentDirection([7, 8], [4, 5, 6]), 'higher');
  assert.equal(consistentDirection([1, 2, 5], [4, 5, 6]), null, 'one pairing (5 vs 4) disagrees');
  assert.equal(consistentDirection([4], [4]), null, 'a tie is not a difference');
  assert.equal(consistentDirection([], [1]), null);
  const rows = [
    { arm: 'bare', finished: true, tokens: { total: 100, output: 10 }, costUsd: 1, durationMs: 5, userTurns: 3, features: { pass: 2, fail: 2 } },
    { arm: 'bare', finished: true, tokens: { total: 120, output: 30 }, costUsd: 2, durationMs: 9, userTurns: 4, features: { pass: 3, fail: 1 } },
    { arm: 'kit', finished: true, tokens: { total: 200, output: 20 }, costUsd: 3, durationMs: 6, userTurns: 5, features: { pass: 4, fail: 0 } },
    { arm: 'kit', finished: true, tokens: { total: 300, output: 25 }, costUsd: 4, durationMs: 7, userTurns: 5, features: { pass: 4, fail: 0 } },
  ];
  const c = consistentDifferences(rows, ['bare', 'kit']);
  const of = (m) => c.find((x) => x.metric === m);
  assert.deepEqual({ ...of('tokens'), label: undefined }, { metric: 'tokens', label: undefined, a: 'kit', b: 'bare', dir: 'higher', pairings: 4 });
  assert.equal(of('output'), undefined, '20 and 25 sit between 10 and 30');
  assert.equal(of('time'), undefined);
  assert.equal(of('userTurns').dir, 'higher');
  assert.equal(of('features').dir, 'higher');
});

test('renderWorkflowResults: tables, consistent marks, trade-offs and the runs to look at', () => {
  const s = SCEN.S3;
  const pass = Object.fromEntries(s.checklist.map((c) => [c.id, 'pass']));
  const failAll = Object.fromEntries(s.checklist.map((c) => [c.id, 'fail']));
  const rows = [
    scoreRow(runRow({ key: 'S3-update-screen|sonnet|bare|1', arm: 'bare', costUsd: 1 }), exam(pass), doneJudge, s, { nudged: true }),
    scoreRow(runRow({ key: 'S3-update-screen|sonnet|bare|2', arm: 'bare', costUsd: 2, timedOutTurns: [4] }), exam(failAll, { started: false, startNote: 'crashed' }), doneJudge, s),
    scoreRow(runRow({ key: 'S3-update-screen|sonnet|kit|1', arm: 'kit', costUsd: 5, infraRetries: 1 }), exam({ ...pass, 's3-f-grid': 'not_checkable' }), doneJudge, s),
    scoreRow(runRow({ key: 'S3-update-screen|sonnet|kit|2', arm: 'kit', costUsd: 6 }), null, null, s),
    scoreRow(runRow({ key: 'S3-update-screen|opus|sp|1', model: 'opus', arm: 'sp' }), null, null, s, { depsMissing: true, depsError: 'npm: offline', scopeFiles: 0 }),
    scoreRow(runRow({ key: 'S3-update-screen|opus|kit|1', model: 'opus', arm: 'kit' }), null, null, s, { fixtureTests: { pass: 20, fail: 13, total: 33, timedOut: true }, scopeFiles: 0 }),
  ];
  const md = renderWorkflowResults({ label: 'test', rows, paused: [{ key: 'S1-add-screen|sonnet|bare|1', step: 'agent', infraRetries: 1 }] });
  assert.match(md, /^# Workflow benchmark \(test\)/);
  assert.match(md, /## S3-update-screen/);
  assert.match(md, /\| sonnet \| bare \| 1\/2 \|/);
  assert.match(md, /\| sonnet \| kit \| 1\/1 \(\+1 not examined\) \|/);
  assert.match(md, /sonnet, cost: kit higher than bare in all 1 pairing/);
  assert.match(md, /kit vs bare: finished 1\/1 vs 1\/2, .*cost more \(\$5\.00 vs \$1\.00\)/);
  assert.match(md, /### Did not finish \(tokens shown apart\)[\s\S]*S3-update-screen\|sonnet\|bare\|2 \| 1k/);
  assert.match(md, /Stopped by an infrastructure failure[\s\S]*S1-add-screen\|sonnet\|bare\|1: stopped at agent/);
  assert.match(md, /Resumed after an infrastructure failure[\s\S]*kit\|1: 1 stop/);
  assert.match(md, /Nudged[\s\S]*bare\|1/);
  assert.match(md, /time limit[\s\S]*bare\|2: turn\(s\) 4/);
  assert.match(md, /could not start the app[\s\S]*bare\|2: crashed/);
  assert.match(md, /could not check[\s\S]*kit\|1: s3-f-grid/);
  assert.match(md, /Not scored yet[\s\S]*kit\|2: examine/);
  assert.match(md, /dependencies could not be installed[\s\S]*opus\|sp\|1: npm: offline/);
  assert.match(md, /Fixture tests stopped at the time limit[\s\S]*opus\|kit\|1/);
  assert.doesNotMatch(md, /\b(better|worse|winner|wins)\b/i);
});

// ---- the batch: spec exports around the runs -------------------------------------------------------

const KITS = {
  bare: { pluginDirs: [], expectPlugins: [], armHash: null, kitCommit: null },
  sp: { pluginDirs: ['/fake/sp'], expectPlugins: ['superpowers@inline'], armHash: 'hsp', kitCommit: null },
  kit: { pluginDirs: ['/fake/sp', '/fake/kit'], expectPlugins: ['superpowers@inline', 'canonspec-kit@inline'], armHash: 'hkit', kitCommit: 'abc' },
};

function fakeServer(log) {
  const s = { owner: null };
  s.api = {
    reset: async () => { log.push(`init ${s.owner}`); },
    createProject: async () => 'proj-1',
    approveScreens: async () => [],
    snapshot: async () => ({ projectId: 'proj-1', screens: [] }),
    backup: async () => {},
    getOwner: () => s.owner,
    setOwner: (k) => { s.owner = k; },
    mcpServerEntry: () => ({ type: 'stdio', command: '/fake/canonspec', args: ['mcp'] }),
    agentEnv: () => ({}),
  };
  return s;
}
const fakeAgent = async ({ kit }) => ({ code: 0, signal: null, stderr: '', events: [
  { type: 'system', subtype: 'init', plugins: kit.expectPlugins.map((source) => ({ source })), skills: [] },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'Built it.' }] } },
  { type: 'result', result: 'ok', total_cost_usd: 0.5, duration_ms: 1000 },
] });
const endingSimulator = async () => ({ text: '{"action":"end_phase","message":"","note":"done"}', costUsd: 0.01 });

function batchDeps(log, server, { failExport = () => false } = {}) {
  const prepareStart = workflowPrepareStart({ prepare: async ({ arm }) => { log.push(`prepare ${arm}`); }, exportStart: async (projectId, outDir) => { log.push(`export-start ${projectId}`); mkdirSync(outDir, { recursive: true }); } });
  return {
    runOne: (o) => runLifecycle(o, { server: server.api, agentTurn: fakeAgent, ask: endingSimulator, mcpEntryFor: () => null, cleanup: async () => {}, prepareStart }),
    exportSpec: async (dir, projectId) => {
      if (failExport(dir)) throw new Error('server down');
      log.push(`export ${dir.split('/').at(-1)} ${projectId}`);
      mkdirSync(join(dir, SPEC_EXPORT), { recursive: true });
    },
    getOwner: () => server.api.getOwner(),
    stopCompanions: () => {},
    log: () => {},
  };
}
const batchOpts = (root) => ({ scenarios: [SCEN.S3], models: ['sonnet'], arms: ['bare', 'sp', 'kit'], n: { S3: 2 }, label: 'test', kits: KITS, root, runsFile: join(root, 'runs.jsonl'), userSkills: [] });

test('batch: a kit run\'s spec is exported before the next run\'s init; the start export comes before its first turn', async () => {
  const root = tmp('batch');
  const log = [];
  const server = fakeServer(log);
  assert.equal(await runWorkflowBatch(batchOpts(root), batchDeps(log, server)), true);
  const kit1 = 'S3-update-screen|sonnet|kit|1';
  assert.deepEqual(log, [
    'init S3-update-screen|sonnet|bare|1', 'prepare bare',
    'init S3-update-screen|sonnet|sp|1', 'prepare sp',
    `init ${kit1}`, 'prepare kit', 'export-start proj-1',
    'export S3-update-screen_sonnet_kit_1 proj-1',
    'init S3-update-screen|sonnet|bare|2', 'prepare bare',
    'init S3-update-screen|sonnet|sp|2', 'prepare sp',
    'init S3-update-screen|sonnet|kit|2', 'prepare kit', 'export-start proj-1',
    'export S3-update-screen_sonnet_kit_2 proj-1',
  ]);
  assert.ok(existsSync(join(root, 'test', 'S3-update-screen_sonnet_kit_1', SPEC_EXPORT_START)));
  assert.ok(!existsSync(join(root, 'test', 'S3-update-screen_sonnet_bare_1', SPEC_EXPORT_START)));
  const rows = readFileSync(join(root, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => typeof r.wallMs === 'number'));
});

test('batch: a failed export stops the batch; the next call exports the recorded kit run first', async () => {
  const root = tmp('resume');
  const log = [];
  const server = fakeServer(log);
  let down = true;
  const deps = batchDeps(log, server, { failExport: () => down });
  const opts = { ...batchOpts(root), n: { S3: 1 } };
  assert.equal(await runWorkflowBatch(opts, deps), false);
  const kitDir = join(root, 'test', 'S3-update-screen_sonnet_kit_1');
  assert.ok(!existsSync(join(kitDir, SPEC_EXPORT)));
  down = false;
  log.length = 0;
  assert.equal(await runWorkflowBatch({ ...opts, n: { S3: 2 } }, deps), true);
  assert.equal(log[0], 'export S3-update-screen_sonnet_kit_1 proj-1', 'the resumed kit run is exported before any init');
  assert.equal(log[1], 'init S3-update-screen|sonnet|bare|2');
  assert.ok(existsSync(join(kitDir, SPEC_EXPORT)));
});

test('batch: a recorded kit run without its export is not exported once another run owns the server', async () => {
  const root = tmp('lost');
  const runsFile = join(root, 'runs.jsonl');
  const dir = join(root, 'test', 'x');
  mkdirSync(dir, { recursive: true });
  writeFileSync(runsFile, JSON.stringify({ key: runKey({ scenario: SCEN.S3, model: 'sonnet', arm: 'kit', rep: 1 }), arm: 'kit', dir, projectId: 'p' }) + '\n');
  const logged = [];
  const exported = [];
  await runWorkflowBatch({ ...batchOpts(root), arms: ['kit'], n: { S3: 1 } }, { runOne: async () => { throw new Error('not expected'); }, exportSpec: async (d) => { exported.push(d); }, getOwner: () => 'S1-add-screen|opus|bare|1', stopCompanions: () => {}, log: (m) => logged.push(m) });
  assert.deepEqual(exported, []);
  assert.match(logged.join('\n'), /no spec export, and the server has been reset since/);
});

test('exportOnce: written whole or not at all, and only once; prepareStart exports the kit start once', async () => {
  const dir = tmp('export');
  const out = join(dir, SPEC_EXPORT);
  let calls = 0;
  const exporter = async (_home, projectId, to) => { calls += 1; writeFileSync(join(to, 'README.md'), `# ${projectId}\n`); return ['README.md']; };
  assert.deepEqual(await exportOnce('/fake-home', 'p1', out, { ensureStarted: async () => {}, exporter }), ['README.md']);
  assert.equal(await exportOnce('/fake-home', 'p1', out, { ensureStarted: async () => {}, exporter }), null);
  assert.equal(calls, 1);
  assert.equal(readFileSync(join(out, 'README.md'), 'utf8'), '# p1\n');
  await assert.rejects(exportOnce('/fake-home', 'p2', join(dir, 'other'), { ensureStarted: async () => {}, exporter: async () => { throw new Error('boom'); } }), /boom/);
  assert.ok(!existsSync(join(dir, 'other')), 'a failed export leaves no folder');

});

test('prepareStart: the kit start export is redone on every init, never kept from an earlier attempt', async () => {
  const starts = [];
  const prep = workflowPrepareStart({ prepare: async () => ({ commit: true }), exportStart: async (pid, to) => { starts.push(pid); mkdirSync(to); writeFileSync(join(to, 'README.md'), `# ${pid}\n`); } });
  const runDir = tmp('prep');
  // A start export left by an init that was retried (another project on the reset server).
  mkdirSync(join(runDir, SPEC_EXPORT_START));
  writeFileSync(join(runDir, SPEC_EXPORT_START, 'stale.md'), 'old\n');
  assert.deepEqual(await prep({ dir: runDir, arm: 'kit', projectId: 'p9' }), { commit: true });
  assert.ok(!existsSync(join(runDir, SPEC_EXPORT_START, 'stale.md')));
  assert.equal(readFileSync(join(runDir, SPEC_EXPORT_START, 'README.md'), 'utf8'), '# p9\n');
  await prep({ dir: tmp('prep-bare'), arm: 'bare', projectId: 'p9' });
  assert.deepEqual(starts, ['p9']);
  // The real exporter path: exportOnce writes into the folder prepareStart just removed.
  const real = workflowPrepareStart({ prepare: async () => {}, exportStart: (pid, to) => exportOnce('/fake-home', pid, to, { ensureStarted: async () => {}, exporter: async (_h, id, dir) => { writeFileSync(join(dir, 'README.md'), `# ${id}\n`); return ['README.md']; } }) });
  await real({ dir: runDir, arm: 'kit', projectId: 'p10' });
  assert.equal(readFileSync(join(runDir, SPEC_EXPORT_START, 'README.md'), 'utf8'), '# p10\n');
});

// ---- code measures -----------------------------------------------------------------------------------

// A run repository as the start state leaves it for bare/sp: the fixture app at the root, docs/ and
// design/, "initial" then "start" commits.
function fixtureRepo() {
  const repo = join(tmp('fixture'), 'repo');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'README.md'), '# Clinic Booking\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  cpSync(join(FIXTURE_DIR, 'app'), repo, { recursive: true, filter: (p) => !/\/(node_modules|data)(\/|$)/.test(p) });
  mkdirSync(join(repo, 'docs', 'spec'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'spec', 'README.md'), '# Spec\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  return repo;
}

test('fixtureTests: the original tests minus the invalidated ones, against the examined code', () => {
  const repo = fixtureRepo();
  const s3 = fixtureTestsFor(repo, SCEN.S3);
  assert.equal(s3.fail, 0);
  assert.equal(s3.total, s3.pass);
  const s1 = fixtureTestsFor(repo, SCEN.S1);
  assert.equal(s1.total, s3.total + 1, 'S3 leaves out its one invalidated test');
  assert.equal(fixtureTestsFor(repo, SCEN.S2), null);

  // The agent's change: 2 h instead of 24 h, its own edit of the test file is overwritten by the
  // original; the invalidated 24 h test is skipped, so nothing fails.
  const clinic = join(repo, 'lib', 'clinic.js');
  const before = readFileSync(clinic, 'utf8');
  const after2h = before.replace(/(ONLINE_CANCEL_LIMIT_HOURS\s*=\s*)24\b/, '$12');
  assert.notEqual(after2h, before);
  writeFileSync(clinic, after2h);
  writeFileSync(join(repo, 'test', 'cancel.test.js'), 'import { test } from "node:test";\ntest("mine", () => {});\n');
  git(repo, 'commit', '-qam', 'two hours');
  assert.deepEqual(fixtureTestsFor(repo, SCEN.S3), { pass: s3.total, fail: 0, total: s3.total });
  const s1After = fixtureTestsFor(repo, SCEN.S1);
  assert.equal(s1After.fail, 1, 'S1 does not invalidate the 24 h test, so it fails there');

  // A broken module fails every test of the files that import it, out of the same total.
  writeFileSync(join(repo, 'lib', 'staff.js'), 'syntax error(\n');
  const broken = fixtureTestsFor(repo, SCEN.S3);
  assert.equal(broken.total, s3.total);
  assert.ok(broken.fail >= 4, `fail ${broken.fail}`);
  assert.equal(broken.pass + broken.fail, broken.total);
});

test('scopeFiles: changes outside the app, its tests, docs/ and design/ since the start commit', () => {
  const repo = fixtureRepo();
  writeFileSync(join(repo, 'lib', 'cancel.js'), '// changed\n');
  writeFileSync(join(repo, 'docs', 'spec', 'README.md'), '# Spec v2\n');
  mkdirSync(join(repo, 'design'), { recursive: true });
  writeFileSync(join(repo, 'design', 'BK-02.html'), '<h1>Pick a time</h1>\n');
  writeFileSync(join(repo, 'README.md'), '# Clinic Booking\n\nNow with a grid.\n');
  mkdirSync(join(repo, 'scripts'), { recursive: true });
  writeFileSync(join(repo, 'scripts', 'seed.js'), '// seed\n');
  mkdirSync(join(repo, '.superpowers', 'brainstorm'), { recursive: true });
  writeFileSync(join(repo, '.superpowers', 'brainstorm', 'state.json'), '{}\n');
  assert.deepEqual(scopeFilesFor(repo, SCEN.S3), { count: 2, files: ['README.md', 'scripts/seed.js'] });
  assert.equal(scopeFilesFor(repo, SCEN.S2), null);
});

test('fixtureTests: declared dependencies without node_modules are installed in the copy; a failed install is depsMissing', () => {
  const repo = fixtureRepo();
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ ...pkg, dependencies: { 'left-pad': '1.3.0' } }, null, 2));
  git(repo, 'commit', '-qam', 'add a dependency');
  // A fake test runner: every fixture test passes, the skipped ones are left out.
  const run = (_cwd, files, skip) => ({ pass: 34 - skip.length, fail: 0, timedOut: false, output: '' });
  const installs = [];
  const ok = fixtureTestsFor(repo, SCEN.S3, { run, install: (cwd) => { installs.push(cwd); return { ok: true }; } });
  assert.deepEqual(ok, { pass: 33, fail: 0, total: 33 });
  assert.equal(installs.length, 1);
  assert.match(installs[0], /code-tests-.*\/app$/);
  assert.deepEqual(fixtureTestsFor(repo, SCEN.S3, { run, install: () => ({ ok: false, error: 'ENOTFOUND registry' }) }), { depsMissing: true, error: 'ENOTFOUND registry' });
  // With node_modules in the code tree, it is linked and nothing is installed.
  mkdirSync(join(repo, 'node_modules', 'left-pad'), { recursive: true });
  assert.deepEqual(fixtureTestsFor(repo, SCEN.S3, { run, install: () => { throw new Error('not expected'); } }), { pass: 33, fail: 0, total: 33 });
  // measureRun records it and leaves fixtureTests null.
  rmSync(join(repo, 'node_modules'), { recursive: true, force: true });
  const runDir = join(repo, '..');
  const m = measureRun({ dir: runDir }, SCEN.S3, { run, install: () => ({ ok: false, error: 'offline' }) });
  assert.equal(m.fixtureTests, null);
  assert.equal(m.depsMissing, true);
  assert.equal(m.depsError, 'offline');
  // The fixture app itself declares none: no install.
  assert.equal(fixtureTestsFor(fixtureRepo(), SCEN.S1, { run, install: () => { throw new Error('not expected'); } }).total, 34);
});
