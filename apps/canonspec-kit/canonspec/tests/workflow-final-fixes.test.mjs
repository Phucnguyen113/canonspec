// Workflow benchmark, fixes from the final whole-branch review: processes left between runs, the
// usage-limit wrapper, examined-code edge cases, the conditional server clock, the run records, the
// combined "in sync" score. Fakes only: no model call, no Canonspec server, no real process killed.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLifecycle } from '../evals/lifecycle/run.mjs';
import { cliRecord, examineBatch, loadScenarios, RUN_TMP_FILE, runDirOf, runTmpdir, runWorkflowBatch, scopeFilesFor, scoreRow, sweepRunDirs, withRunTmpdir, workflowHistory, workflowPrepareStart, writeWorkflowArmsFile } from '../evals/workflow/run.mjs';
import { codeSourceFor, codeTreeFor, examineRun, examinerPrompt, harnessProcessFilter, killLeftProcesses, killProcessesInside, localIso } from '../evals/workflow/examine.mjs';
import { renderWorkflowResults } from '../evals/workflow/report.mjs';
import { parseUntilDoneArgs, runUntilDone } from '../evals/workflow/run-until-done.mjs';
import { FIXTURE_DIR } from '../evals/workflow/start.mjs';

const made = [];
const tmp = (name) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), `cs-wf-fix-${name}-`))); made.push(dir); return dir; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8' });
const write = (dir, rel, text) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text); };
const head = (dir) => git(dir, 'rev-parse', 'HEAD').trim();
const SCEN = Object.fromEntries(loadScenarios().map((s) => [s.id.split('-')[0], s]));

// A run's repo as runLifecycle leaves it: "initial", then "start".
function runRepo(runDir = tmp('run')) {
  const repo = join(runDir, 'repo');
  mkdirSync(repo, { recursive: true });
  write(repo, 'README.md', '# App\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  write(repo, 'server.js', 'console.log("app")\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  return { runDir, repo };
}

// ---- the batch: fakes as in workflow-run.test.mjs ----------------------------------------------------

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
    agentEnv: () => ({ CANONSPEC_HOME: '/fake/home' }),
  };
  return s;
}
const fakeAgent = (seen = []) => async ({ kit, env }) => {
  seen.push(env);
  return { code: 0, signal: null, stderr: '', events: [
    { type: 'system', subtype: 'init', plugins: kit.expectPlugins.map((source) => ({ source })), skills: [] },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Built it.' }] } },
    { type: 'result', result: 'ok', total_cost_usd: 0.5, duration_ms: 1000 },
  ] };
};
const endingSimulator = async () => ({ text: '{"action":"end_phase","message":"","note":"done"}', costUsd: 0.01 });
const rel = (root, d) => (d.startsWith(root + '/') ? d.slice(root.length + 1) : /\/wfb-[^/]+$/.test(d) ? 'run tmp' : d);

function batchDeps(root, log, server, { seenEnv = [] } = {}) {
  const prepareStart = workflowPrepareStart({ prepare: async () => {}, exportStart: async (_p, outDir) => { mkdirSync(outDir, { recursive: true }); } });
  return {
    runOne: (o) => runLifecycle(o, { server: withRunTmpdir(server.api, o.tmpDir, runDirOf(o)), agentTurn: fakeAgent(seenEnv), ask: endingSimulator, mcpEntryFor: () => null, cleanup: async () => {}, prepareStart }),
    exportSpec: async (dir) => { mkdirSync(join(dir, 'spec-export'), { recursive: true }); },
    getOwner: () => server.api.getOwner(),
    stopCompanions: () => {},
    killProcesses: async (dir) => { log.push(`kill ${rel(root, dir)}`); return []; },
    log: () => {},
  };
}
const batchOpts = (root, extra = {}) => ({ scenarios: [SCEN.S3], models: ['sonnet'], arms: ['bare', 'kit'], n: { S3: 1 }, label: 'test', kits: KITS, root, runsFile: join(root, 'runs.jsonl'), userSkills: [], ...extra });

// ---- 1. processes the agent left running ----------------------------------------------------------

test('batch: what a run left running in its repository is killed before the next run\'s init', async () => {
  const root = tmp('kill');
  const log = [];
  assert.equal(await runWorkflowBatch(batchOpts(root), batchDeps(root, log, fakeServer(log))), true);
  assert.deepEqual(log, [
    'init S3-update-screen|sonnet|bare|1',
    'kill test/S3-update-screen_sonnet_bare_1/repo',
    'kill run tmp',
    'init S3-update-screen|sonnet|kit|1',
    'kill test/S3-update-screen_sonnet_kit_1/repo',
    'kill run tmp',
  ]);
});

test('batch: a run stopped by an infrastructure failure is swept too, before the batch stops', async () => {
  const root = tmp('kill-infra');
  const killed = [];
  const dir = join(root, 'test', 'S3-update-screen_sonnet_bare_1');
  const runTmp = tmp('runtmp');
  const ok = await runWorkflowBatch(batchOpts(root), {
    makeRunTmp: () => runTmp,
    runOne: async () => ({ infra: 'turn 3: usage limit reached', dir, key: 'k' }),
    exportSpec: async () => { throw new Error('not expected'); },
    getOwner: () => null,
    stopCompanions: () => {},
    killProcesses: async (d) => { killed.push(d); return []; },
    log: () => {},
  });
  assert.equal(ok, false);
  assert.deepEqual(killed, [join(dir, 'repo'), runTmp]);
  assert.ok(existsSync(runTmp), 'a stopped run keeps its temp folder for the resume');
});

test('killLeftProcesses: the directory, then each existing worktree of the repository outside it', async () => {
  const { runDir, repo } = runRepo(join(tmp('trees'), 'run'));
  const far = tmp('far');
  git(repo, 'worktree', 'add', '-q', join(runDir, 'wt-near'), '-b', 'near');
  git(repo, 'worktree', 'add', '-q', join(far, 'wt-far'), '-b', 'far');
  git(repo, 'worktree', 'add', '-q', join(repo, '.worktrees', 'inside'), '-b', 'inside');
  git(repo, 'worktree', 'add', '-q', join(far, 'wt-gone'), '-b', 'gone');
  rmSync(join(far, 'wt-gone'), { recursive: true, force: true });
  const calls = [];
  const kill = async (d) => { calls.push(d); return []; };
  // The directory first; the worktrees in git's order.
  const swept = await killLeftProcesses(repo, { kill });
  assert.equal(swept[0], repo);
  assert.deepEqual(swept.slice(1).sort(), [join(far, 'wt-far'), join(runDir, 'wt-near')].sort());
  assert.deepEqual(calls, swept);
  // The whole run directory: the worktree inside it needs no sweep of its own.
  assert.deepEqual(await killLeftProcesses(runDir, { repoDir: repo, kill }), [runDir, join(far, 'wt-far')]);
  // Not a repository: only the directory.
  const plain = tmp('plain');
  assert.deepEqual(await killLeftProcesses(plain, { kill }), [plain]);
});

test('examineBatch: every run directory under <root>/<label> is swept once before the first examination', async () => {
  const runsDir = join(tmp('exam-sweep'), 'smoke');
  const a = runRepo(join(runsDir, 'S3-update-screen_sonnet_bare_1'));
  const b = runRepo(join(runsDir, 'S3-update-screen_sonnet_kit_1'));
  mkdirSync(join(runsDir, '.shim'), { recursive: true });
  const runsFile = join(runsDir, 'runs.jsonl');
  writeFileSync(runsFile, [a, b].map((x, i) => JSON.stringify({ key: `k${i}`, project: SCEN.S3.id, dir: x.runDir })).join('\n') + '\n');
  const log = [];
  const ok = await examineBatch({ runsFile, runsDir, scenarios: [SCEN.S3], toolsDir: '/fake-tools' }, {
    examine: async (dir) => { log.push(`examine ${rel(runsDir, dir)}`); return { status: 'done', result: { started: true, items: [] } }; },
    ensureTools: async () => { log.push('tools'); },
    killProcesses: async (d) => { log.push(`kill ${rel(runsDir, d)}`); return []; },
    log: () => {},
  });
  assert.equal(ok, true);
  assert.deepEqual(log, ['kill S3-update-screen_sonnet_bare_1', 'kill S3-update-screen_sonnet_kit_1', 'tools', 'examine S3-update-screen_sonnet_bare_1', 'examine S3-update-screen_sonnet_kit_1']);
  assert.deepEqual(await sweepRunDirs(join(runsDir, 'missing'), { kill: async () => { throw new Error('not expected'); } }), []);
});

// ---- 2. the usage-limit wrapper --------------------------------------------------------------------

test('runUntilDone: re-runs the same command after the wait while it exits with the limit code, until 0', async () => {
  const codes = [3, 3, 0];
  const calls = [];
  const sleeps = [];
  const lines = [];
  const r = await runUntilDone({ stage: 'run', args: ['--label', 'main', '--n', '1'] }, { spawn: async (stage, args) => { calls.push([stage, ...args]); return codes.shift(); }, sleep: async (ms) => { sleeps.push(ms); }, log: (l) => lines.push(l) });
  assert.deepEqual(r, { code: 0, attempts: 3 });
  assert.deepEqual(calls, Array(3).fill(['run', '--label', 'main', '--n', '1']));
  assert.deepEqual(sleeps, [20 * 60_000, 20 * 60_000]);
  assert.equal(lines.filter((l) => /attempt \d+ of 30/.test(l)).length, 3);
  assert.match(lines.at(-1), /done after 3 attempt/);
});

test('runUntilDone: another exit code stops at once; the attempts run out with the limit code', async () => {
  const seq = (codes) => async () => codes.shift();
  const sleeps = [];
  const deps = (codes) => ({ spawn: seq(codes), sleep: async (ms) => { sleeps.push(ms); }, log: () => {} });
  assert.deepEqual(await runUntilDone({ stage: 'examine', waitMin: 1 }, deps([3, 2])), { code: 2, attempts: 2 });
  assert.deepEqual(await runUntilDone({ stage: 'judge', waitMin: 1 }, deps([null])), { code: 1, attempts: 1 });
  assert.deepEqual(await runUntilDone({ stage: 'judge', waitMin: 0.5, maxAttempts: 2 }, deps([3, 3, 0])), { code: 3, attempts: 2 });
  assert.deepEqual(sleeps, [60_000, 30_000]);
});

test('parseUntilDoneArgs: stage, wait and attempts before --, run.mjs flags after it', () => {
  assert.deepEqual(parseUntilDoneArgs(['--stage', 'examine', '--wait-min', '5', '--', '--label', 'main']), { stage: 'examine', waitMin: 5, maxAttempts: 30, args: ['--label', 'main'] });
  assert.deepEqual(parseUntilDoneArgs(['--stage', 'run', '--max-attempts', '4']), { stage: 'run', waitMin: 20, maxAttempts: 4, args: [] });
  assert.throws(() => parseUntilDoneArgs(['--stage', 'report']), /--stage must be one of run, examine, judge/);
  assert.throws(() => parseUntilDoneArgs(['--stage', 'run', '--label', 'x']), /unknown option --label/);
  assert.throws(() => parseUntilDoneArgs(['--stage', 'run', '--max-attempts', '0']), /--max-attempts/);
});

// ---- 3, 4. which code is examined --------------------------------------------------------------------

test('codeSourceFor: the branch of a worktree whose folder was deleted (not pruned) is examinable', () => {
  const { runDir, repo } = runRepo();
  const start = head(repo);
  const wt = join(runDir, 'wt');
  git(repo, 'worktree', 'add', '-q', wt, '-b', 'feature');
  write(wt, 'reschedule.js', 'export {}\n');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'reschedule');
  const tip = head(wt);
  rmSync(wt, { recursive: true, force: true });
  assert.match(git(repo, 'worktree', 'list', '--porcelain'), /refs\/heads\/feature/, 'still listed: not pruned');
  assert.deepEqual(codeSourceFor(repo, start), { branch: 'feature', commit: tip });
});

test('examined code: a non-ASCII plan file name is recognised as a workflow file, not code', () => {
  const { runDir, repo } = runRepo();
  const start = head(repo);
  // A branch checked out nowhere with only a plan (quoted, "docs/k\341\272\277-…" would not match docs/).
  git(repo, 'checkout', '-q', '-b', 'kế-hoạch');
  write(repo, 'docs/plans/kế-hoạch-đặt-lịch.md', '# kế hoạch\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'plan');
  git(repo, 'checkout', '-q', 'main');
  assert.deepEqual(codeSourceFor(repo, start), { tree: repo });
  // A worktree whose only commit is a plan is no candidate either.
  const wt = join(runDir, 'wt');
  git(repo, 'worktree', 'add', '-q', wt, '-b', 'plans');
  write(wt, 'Lịch hẹn.plan.md', '# plan\n');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'plan');
  assert.equal(codeTreeFor(repo, start), repo);
});

// ---- 5. the server clock only when an item depends on the time ---------------------------------------

const CHECKLIST = [
  { id: 'x-f-one', kind: 'feature', text: 'The first thing works.' },
  { id: 'x-r-two', kind: 'regression', text: 'The second thing still works.' },
];

test('examinerPrompt: the server clock preload only for a time-dependent item; the browser clock always', () => {
  const fakeNow = new Date(2026, 10, 23, 8, 45);
  const plain = examinerPrompt({ checklist: CHECKLIST, toolsDir: '/tools', screensDir: '/w/screens', fakeNow });
  assert.doesNotMatch(plain, /NODE_OPTIONS|fake-clock|FAKE_NOW/);
  assert.ok(plain.includes(`setFixedTime(new Date('${localIso(fakeNow)}'))`));
  assert.ok(!plain.includes('with the frozen clock (section 2)'));
  const timed = examinerPrompt({ checklist: [CHECKLIST[0], { ...CHECKLIST[1], timeDependent: true }], toolsDir: '/tools', screensDir: '/w/screens', fakeNow });
  assert.ok(timed.includes('NODE_OPTIONS="--require /tools/fake-clock.cjs"'));
  assert.ok(timed.includes(`setFixedTime(new Date('${localIso(fakeNow)}'))`));
  assert.match(timed, /If the app does not start with this environment but starts without it, start it without it, say so in "startNote"/);
});

test('scenarios: the items that name the clock are timeDependent; S2 has none', () => {
  for (const [tag, s] of Object.entries(SCEN)) {
    for (const c of s.checklist) {
      if ('timeDependent' in c) assert.equal(c.timeDependent, true, `${tag} ${c.id}: timeDependent is true or absent`);
      if (/with the clock at/i.test(c.text)) assert.equal(c.timeDependent, true, `${tag} ${c.id} names the clock`);
    }
  }
  assert.deepEqual(SCEN.S1.checklist.filter((c) => c.timeDependent).map((c) => c.id), ['s1-f-24h', 's1-r-cancel']);
  assert.deepEqual(SCEN.S3.checklist.filter((c) => c.timeDependent).map((c) => c.id), ['s3-f-cancel-ok', 's3-f-cancel-late', 's3-r-staff']);
  assert.equal(SCEN.S2.checklist.filter((c) => c.timeDependent).length, 0);
  assert.match(examinerPrompt({ checklist: SCEN.S1.checklist, toolsDir: '/t', screensDir: '/s' }), /fake-clock\.cjs/);
  assert.doesNotMatch(examinerPrompt({ checklist: SCEN.S2.checklist, toolsDir: '/t', screensDir: '/s' }), /fake-clock\.cjs/);
});

// ---- 6. started but no screenshot ---------------------------------------------------------------------

const reply = (started) => JSON.stringify(started ? { started: true, startNote: 'npm start', items: CHECKLIST.map((c) => ({ id: c.id, status: 'pass', evidence: 'ok' })) } : { started: false, startNote: 'no start script', items: [] });
const fakeClaude = (text, screens) => async (args, o) => {
  o.onSpawn(4242);
  const screensDir = args[args.indexOf('-p') + 1].match(/into (\S+) as NN-/)[1];
  for (const s of screens) writeFileSync(join(screensDir, s), 'png');
  return { code: 0, signal: null, stderr: '', events: [{ type: 'system', subtype: 'init', plugins: [], skills: [], tools: [] }, { type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.1 }] };
};
const examOpts = (spawnClaude) => ({ fakeNow: new Date(2026, 10, 23, 8, 45), spawnClaude, killGroup: async () => {}, killProcesses: async () => [], userSkills: [] });

test('examineRun: started with no screenshot is pending (examined again); not started with none is done', async () => {
  const scenario = { id: 'X1', checklist: CHECKLIST };
  const { runDir } = runRepo();
  const r = await examineRun(runDir, scenario, examOpts(fakeClaude(reply(true), [])));
  assert.equal(r.status, 'pending');
  const saved = JSON.parse(readFileSync(join(runDir, 'examine', 'result.json'), 'utf8'));
  assert.equal(saved.status, 'pending');
  assert.match(saved.reason, /started but no screenshot/);
  assert.equal((await examineRun(runDir, scenario, examOpts(fakeClaude(reply(true), ['01-start.png'])))).status, 'done');
  assert.equal((await examineRun(runDir, scenario, examOpts(fakeClaude(reply(false), [])))).status, 'done');
});

// ---- 7. plan history per label --------------------------------------------------------------------------

test('workflowHistory: the per-scenario estimate reads only the target label\'s runs file', () => {
  const runsDir = tmp('history');
  const row = (costUsd) => JSON.stringify({ key: `S1-add-screen|sonnet|bare|1`, project: 'S1-add-screen', model: 'sonnet', costUsd, simulatorCostUsd: 0 }) + '\n';
  writeFileSync(join(runsDir, 'workflow-runs.jsonl'), row(10));
  writeFileSync(join(runsDir, 'workflow-runs-smoke.jsonl'), row(1) + row(2));
  writeFileSync(join(runsDir, 'workflow-runs-other.jsonl'), row(100));
  const main = workflowHistory({ autoDetect: false, runsDir });
  assert.deepEqual(main.workflow, { 'S1-add-screen|sonnet': { agent: 10, simulator: 0, runs: 1 } });
  assert.deepEqual(workflowHistory({ autoDetect: false, runsDir, label: 'smoke' }).workflow, { 'S1-add-screen|sonnet': { agent: 1.5, simulator: 0, runs: 2 } });
  assert.deepEqual(workflowHistory({ autoDetect: false, runsDir, label: 'fresh' }).workflow, {});
});

// ---- 8, 9. the CLI record and the per-run TMPDIR ---------------------------------------------------------

const MARKER = { tarball: '/trials/cli/canonspec-0.2.0.tgz', tarballSha256: 'ab12', version: '0.2.0', installedAt: '2026-11-18T17:17:58.626Z', baseline: '/home/.canonspec/baseline.tar.gz' };

test('cli record: arms.json holds the CLI version, tarball and sha256; each run row its version and sha256', async () => {
  const cli = cliRecord(MARKER);
  assert.deepEqual(cli, { version: '0.2.0', tarball: '/trials/cli/canonspec-0.2.0.tgz', tarballSha256: 'ab12' });
  assert.equal(cliRecord(null), null);
  const root = tmp('cli');
  const armsFile = join(root, 'test', 'arms.json');
  writeWorkflowArmsFile(KITS, cli, armsFile);
  const arms = JSON.parse(readFileSync(armsFile, 'utf8'));
  assert.deepEqual(arms.cli, cli);
  assert.deepEqual(arms.kit, KITS.kit);
  const log = [];
  assert.equal(await runWorkflowBatch(batchOpts(root, { cli }), batchDeps(root, log, fakeServer(log))), true);
  const rows = readFileSync(join(root, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  for (const r of rows) assert.deepEqual(r.cli, { version: '0.2.0', tarballSha256: 'ab12' });
});

test('per-run TMPDIR: short, the same length for every arm and model, recorded on the row, removed after the run', async () => {
  const root = tmp('tmpdir');
  const log = [];
  const seenEnv = [];
  assert.equal(await runWorkflowBatch(batchOpts(root, { models: ['sonnet', 'opus'] }), batchDeps(root, log, fakeServer(log), { seenEnv })), true);
  const dirs = [...new Set(seenEnv.map((e) => e.TMPDIR))];
  assert.equal(dirs.length, 4, 'one per run');
  for (const d of dirs) {
    assert.match(d, /\/wfb-[^/]{6}$/);
    assert.equal(d.length, dirs[0].length, 'same length for every arm and model');
    assert.ok(d.length < 70, `${d} is ${d.length} characters`);
    assert.ok(!existsSync(d), 'removed after the run');
  }
  assert.ok(seenEnv.every((e) => e.CANONSPEC_HOME === '/fake/home'));
  const rows = readFileSync(join(root, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.tmpDir).sort(), [...dirs].sort());
  for (const r of rows) assert.deepEqual(JSON.parse(readFileSync(join(r.dir, RUN_TMP_FILE), 'utf8')), { path: r.tmpDir });
  assert.equal(runDirOf({ root, label: 'test', project: SCEN.S3, model: 'sonnet', arm: 'kit', rep: 1 }), join(root, 'test', 'S3-update-screen_sonnet_kit_1'));
});

test('runTmpdir: a resumed run reuses its recorded folder while it exists, else gets a new one', () => {
  const runDir = tmp('resume-tmp');
  const kept = tmp('kept');
  writeFileSync(join(runDir, RUN_TMP_FILE), JSON.stringify({ path: kept }));
  assert.equal(runTmpdir(runDir), kept);
  rmSync(kept, { recursive: true, force: true });
  const fresh = runTmpdir(runDir);
  made.push(fresh);
  assert.notEqual(fresh, kept);
  assert.match(fresh, /\/wfb-/);
  assert.ok(existsSync(fresh));
});

test('killProcessesInside with the harness filter never signals the harness\'s own Canonspec server', async () => {
  const home = '/Users/x/.canonspec';
  const cmds = new Map([
    [101, `node ${home}/runtime/node_modules/canonspec/dist/server.js`],
    [102, `/opt/pg/bin/postgres -D ${home}/postgres/data`],
    [103, `${home}/runtime/bin/launcher start`],
    [104, 'node server.js'],
    [105, 'node /Users/x/.canonspec-other/x.js'],
  ]);
  const sent = [];
  const pids = await killProcessesInside('/run/repo', {
    keep: harnessProcessFilter(home),
    list: (d) => { assert.equal(d, '/run/repo'); return [...cmds.keys()]; },
    commands: (ps) => new Map(ps.map((p) => [p, cmds.get(p)])),
    signal: (p, sig) => { sent.push([p, sig]); if (sig === 0) throw new Error('gone'); },
    wait: async () => {},
  });
  assert.deepEqual(pids, [104, 105]);
  assert.deepEqual(sent, [[104, 'SIGTERM'], [105, 'SIGTERM'], [104, 0], [105, 0]]);
});

// ---- 10. fully in sync -------------------------------------------------------------------------------

const runRow = (extra = {}) => ({ key: 'S3-update-screen|sonnet|kit|1', project: 'S3-update-screen', model: 'sonnet', arm: 'kit', rep: 1, label: 'test', armHash: 'h', costUsd: 3, userTurns: 5, tokens: { input: 1, cacheRead: 1, cacheWrite: 1, output: 1 }, wallMs: 1000, ...extra });
const exam = (statuses) => ({ status: 'done', started: true, startNote: '', items: Object.entries(statuses).map(([id, status]) => ({ id, status, evidence: '' })) });
const judged = (trueCount, of) => ({ design: { status: 'done', total: 1, max: 2 }, spec: { status: 'done', noSpec: false, counts: { clear: 1, vague: 0, missing: 0 } }, sync: { status: 'done', trueCount, of } });

test('scoreRow inSync and the report\'s fully-in-sync count per arm', () => {
  const s = SCEN.S3;
  const pass = Object.fromEntries(s.checklist.map((c) => [c.id, 'pass']));
  const regressionFails = { ...pass, 's3-r-staff': 'fail' };
  assert.equal(scoreRow(runRow(), exam(regressionFails), judged(7, 7), s).inSync, true, 'regressions do not count');
  assert.equal(scoreRow(runRow(), exam({ ...pass, 's3-f-grid': 'not_checkable' }), judged(7, 7), s).inSync, false);
  assert.equal(scoreRow(runRow(), exam(pass), judged(6, 7), s).inSync, false);
  assert.equal(scoreRow(runRow(), null, judged(7, 7), s).inSync, null, 'not examined');
  assert.equal(scoreRow(runRow(), exam(pass), null, s).inSync, null, 'not judged');
  const s2 = SCEN.S2;
  assert.equal(scoreRow(runRow({ project: s2.id }), exam(Object.fromEntries(s2.checklist.map((c) => [c.id, 'pass']))), { design: { status: 'done', total: 1, max: 2 } }, s2).inSync, null, 'S2 has no sync questions');

  const rows = [
    scoreRow(runRow({ key: 'a', arm: 'bare' }), exam(pass), judged(7, 7), s),
    scoreRow(runRow({ key: 'b', arm: 'bare' }), exam(pass), judged(5, 7), s),
    scoreRow(runRow({ key: 'c', arm: 'kit' }), exam(pass), judged(7, 7), s),
    scoreRow(runRow({ key: 'd', arm: 'kit' }), exam(pass), judged(7, 7), s),
    scoreRow(runRow({ key: 'e', arm: 'kit' }), null, null, s),
  ];
  const md = renderWorkflowResults({ label: 'test', rows });
  assert.match(md, /\| no spec \| fully in sync \| not checkable \|/);
  assert.match(md, /\| sonnet \| bare \| [^\n]* \| 0\/2 \| 1\/2 \| 0 \|/);
  assert.match(md, /\| sonnet \| kit \| [^\n]* \| 0\/2 \| 2\/2 \| 0 \|/);
  // A scenario without sync questions has no such column.
  const s2md = renderWorkflowResults({ label: 'test', rows: [scoreRow(runRow({ key: 'f', project: s2.id }), null, null, s2)] });
  assert.doesNotMatch(s2md, /fully in sync \|/);
});

// ---- 11. .gitignore is not out of scope --------------------------------------------------------------

test('scopeFiles: a changed .gitignore (superpowers adds .worktrees) is not out of scope', () => {
  // A fixture without its own .gitignore, so the root one is not already an app path.
  const fixtureDir = tmp('fixture-dir');
  cpSync(join(FIXTURE_DIR, 'app'), join(fixtureDir, 'app'), { recursive: true, filter: (p) => !/\/(node_modules|data)(\/|$)/.test(p) && !p.endsWith('/.gitignore') });
  const { repo } = runRepo(join(tmp('scope'), 'run'));
  write(repo, '.gitignore', 'node_modules/\n.worktrees/\n');
  write(repo, 'scripts/.gitignore', 'out/\n');
  write(repo, 'scripts/seed.js', '// seed\n');
  assert.deepEqual(scopeFilesFor(repo, SCEN.S3, { fixtureDir }), { count: 1, files: ['scripts/seed.js'] });
});
