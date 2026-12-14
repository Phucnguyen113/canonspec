#!/usr/bin/env node
// The workflow benchmark's runner (spec §5–§6): bare / sp / kit on scenarios S1 (add a screen), S2
// (small MVP), S3 (update a finished screen), with the lifecycle harness's simulated person, then an
// examiner, judges and a report. See README.md in this directory.
//
//   node canonspec/evals/workflow/run.mjs plan    [--models opus,sonnet] [--scenarios S1,S2,S3] [--n S1=3,S2=2,S3=3] [--arms bare,sp,kit]
//                                                  [--phases <k>: the first k phases of every scenario]
//   (M1, the multi-session scenario, runs only when --n names it: --scenarios M1 --n M1=1; multi.mjs)
//   node canonspec/evals/workflow/run.mjs run     …same flags… [--label main] [--tarball <canonspec.tgz>]
//   node canonspec/evals/workflow/run.mjs examine [--label main]
//   node canonspec/evals/workflow/run.mjs judge   [--label main]
//   node canonspec/evals/workflow/run.mjs report  [--label main]
//   (run, examine and judge through usage limits: run-until-done.mjs)
//
// plan and report make no model call. run, examine and judge do: ask the user before each batch.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stopCompanions } from '../run.mjs';
import { SUPERPOWERS_TAG, writeArmsFile } from '../benchmark/arms.mjs';
import { benchmarkFile, checkLabel, DEFAULT_LABEL, infraGuard, readJsonl } from '../lib/runs.mjs';
import { armHashConflicts, CLAUDE_TOKEN_FIELDS, lifecycleHistory, runDirName, runLifecycle, serverDeps, writeOpenShim } from '../lifecycle/run.mjs';
import * as srv from '../lifecycle/server.mjs';
import { buildWorkflowArms, WORKFLOW_ARMS } from './arms.mjs';
import { multiAfterPhase, multiPrepareStart, personaForSession, pinFileOf, readPin, withAccountPin } from './multi.mjs';
import { exportSpecMarkdown, FIXTURE_DIR, makePrepareStart } from './start.mjs';
import { codeSourceFor, ensureExaminerTools, examineRun, EXAMINER_TOOLS_DIR, harnessProcessFilter, isWorkflowPath, killLeftProcesses, killProcessesInside, startCommitOf, stripWorkflowFiles } from './examine.mjs';
import { judgeRun, partsFor } from './judges.mjs';
import { renderWorkflowResults } from './report.mjs';
import { scoreMultiRow } from './report-multi.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const evalsDir = join(here, '..');
export const SCENARIOS_DIR = join(here, 'scenarios');
// Durable outputs: <root>/<label>/<scenario>_<model>_<arm>_<rep>/ per run.
export const WORKFLOW_ROOT = join(homedir(), 'php', 'kit-trials', 'workflow');
export const RUNS_FILE = (label = DEFAULT_LABEL) => benchmarkFile(here, 'workflow-runs', label);
export const SCORES_FILE = (label = DEFAULT_LABEL) => benchmarkFile(here, 'workflow-scores', label);
export const RESULTS_MD = (label = DEFAULT_LABEL) => join(here, label === DEFAULT_LABEL ? 'RESULTS-workflow.md' : `RESULTS-workflow-${checkLabel(label)}.md`);
export const DEFAULT_MODELS = ['opus', 'sonnet'];
export const DEFAULT_N = { S1: 3, S2: 2, S3: 3 };
// Run order: S3, S1, S2; sonnet before opus; within a scenario × model rep by rep, the arms in turn,
// so a batch stopped midway leaves the arms balanced.
export const SCENARIO_ORDER = ['S3', 'S1', 'S2'];
export const MODEL_ORDER = ['sonnet', 'opus'];
// The kit's Canonspec project as Markdown (exportSpecMarkdown): at the start (after the start state)
// and at the end of the run. The judges read both.
export const SPEC_EXPORT = 'spec-export';
export const SPEC_EXPORT_START = 'spec-export-start';
const FIXTURE_TEST_TIMEOUT_MS = 120_000;
const MEASURES_FILE = 'measures.json';

const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(o, null, 2) + '\n'); };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
const indexIn = (order, x) => (order.includes(x) ? order.indexOf(x) : order.length);

// ---- scenarios -------------------------------------------------------------------------------------

export const scenarioTag = (s) => s.id.split('-')[0];

// Every scenario file, or those whose id or tag (S1, S2, S3) is in `ids`.
export function loadScenarios(ids = null) {
  const all = readdirSync(SCENARIOS_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(SCENARIOS_DIR, f), 'utf8')));
  if (!ids?.length) return all;
  const unknown = ids.filter((i) => !all.some((s) => s.id === i || scenarioTag(s) === i));
  if (unknown.length) throw new Error(`unknown scenario(s) ${unknown.join(', ')}; scenarios are ${all.map((s) => s.id).join(', ')}`);
  return all.filter((s) => ids.includes(s.id) || ids.includes(scenarioTag(s)));
}

// --phases k: every scenario cut to its first k phases (a smoke run); unchanged without k.
export function trimPhases(scenarios, k) {
  if (k === null || k === undefined || k === '') return scenarios;
  if (!/^[1-9]\d*$/.test(String(k))) throw new Error(`bad --phases ${JSON.stringify(k)}: use a number of phases, 1 or more`);
  return scenarios.map((s) => ({ ...s, phases: s.phases.slice(0, Number(k)) }));
}

// Reps per scenario tag: DEFAULT_N, overridden by "S1=3,S2=2,M1=1" or by one number for all (the
// DEFAULT_N tags only: a multi-session scenario runs only when named).
export function parseN(text) {
  const n = { ...DEFAULT_N };
  if (text === null || text === undefined || text === '') return n;
  if (/^\d+$/.test(text)) return Object.fromEntries(Object.keys(n).map((k) => [k, Number(text)]));
  for (const part of text.split(',').filter(Boolean)) {
    const m = part.match(/^([SM]\d+)=(\d+)$/);
    if (!m) throw new Error(`bad --n ${JSON.stringify(text)}: use S1=3,S2=2,S3=3,M1=1 or one number`);
    n[m[1]] = Number(m[2]);
  }
  return n;
}

// The runs in batch order: [{ scenario, model, arm, rep }].
export function orderRuns({ scenarios, models, arms, n }) {
  const ss = [...scenarios].sort((a, b) => indexIn(SCENARIO_ORDER, scenarioTag(a)) - indexIn(SCENARIO_ORDER, scenarioTag(b)));
  const ms = [...models].sort((a, b) => indexIn(MODEL_ORDER, a) - indexIn(MODEL_ORDER, b));
  const as = [...arms].sort((a, b) => indexIn(WORKFLOW_ARMS, a) - indexIn(WORKFLOW_ARMS, b));
  const out = [];
  for (const scenario of ss) for (const model of ms) for (let rep = 1; rep <= (n[scenarioTag(scenario)] ?? 0); rep++) for (const arm of as) out.push({ scenario, model, arm, rep });
  return out;
}

export const runKey = ({ scenario, model, arm, rep }) => `${scenario.id}|${model}|${arm}|${rep}`;

// ---- plan ------------------------------------------------------------------------------------------

// Cost history: per model, the agent's and the simulator's mean cost per user turn over earlier
// lifecycle runs (lifecycle-runs*.jsonl under evals/, plus `files`); per scenario × model, the mean
// cost of earlier workflow runs of the target label only (its workflow-runs[-label].jsonl in runsDir:
// a smoke batch or another label never sets the estimate); the single-turn eval mean as a fallback.
// files: extra lifecycle-runs*.jsonl files (--history); when neither they nor this tree hold a usable
// lifecycle run, the other worktrees of this repository are searched (otherWorktreeHistory).
export function workflowHistory({ files = [], autoDetect = true, label = DEFAULT_LABEL, runsDir = here } = {}) {
  const found = readdirSync(evalsDir, { recursive: true }).map(String);
  const usable = (fs) => fs.flatMap((f) => readJsonl(f, { warn: () => {} })).filter((r) => typeof r.costUsd === 'number' && r.userTurns > 0);
  let lifecycleFiles = [...found.filter((f) => /(^|\/)lifecycle-runs[^/]*\.jsonl$/.test(f)).map((f) => join(evalsDir, f)), ...files];
  let rows = usable(lifecycleFiles);
  if (!rows.length && autoDetect) {
    lifecycleFiles = otherWorktreeHistory();
    rows = usable(lifecycleFiles);
  }
  // The same run copied into several worktrees counts once.
  const seen = new Set();
  const lifecycle = rows.filter((r) => { const k = `${r.key}|${r.label}|${r.costUsd}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const perTurn = {};
  for (const r of lifecycle) {
    const g = (perTurn[r.model] ??= { agent: 0, simulator: 0, turns: 0, runs: 0 });
    g.agent += r.costUsd; g.simulator += r.simulatorCostUsd ?? 0; g.turns += r.userTurns; g.runs += 1;
  }
  const workflowRows = readJsonl(benchmarkFile(runsDir, 'workflow-runs', label), { warn: () => {} }).filter((r) => typeof r.costUsd === 'number');
  const workflow = {};
  for (const r of workflowRows) {
    const g = (workflow[`${r.project}|${r.model}`] ??= { agent: 0, simulator: 0, runs: 0 });
    g.agent += r.costUsd; g.simulator += r.simulatorCostUsd ?? 0; g.runs += 1;
  }
  let singleTurn = {};
  try { singleTurn = lifecycleHistory().perTurn ?? {}; } catch { /* no eval history */ }
  return {
    lifecycleFiles: lifecycleFiles.filter((f) => usable([f]).length),
    lifecycleRuns: lifecycle.length,
    perTurn: Object.fromEntries(Object.entries(perTurn).map(([m, g]) => [m, { agent: g.agent / g.turns, simulator: g.simulator / g.turns, runs: g.runs, turns: g.turns }])),
    workflow: Object.fromEntries(Object.entries(workflow).map(([k, g]) => [k, { agent: g.agent / g.runs, simulator: g.simulator / g.runs, runs: g.runs }])),
    singleTurn,
  };
}

// lifecycle-runs*.jsonl of the repository's other worktrees (the lifecycle batches ran in another
// worktree and their result files are not committed), e.g. feat.canonspec-kit's
// apps/canonspec-kit/canonspec/evals/lifecycle/lifecycle-runs*.jsonl.
export function otherWorktreeHistory() {
  const rel = join('apps', 'canonspec-kit', 'canonspec', 'evals', 'lifecycle');
  let roots = [];
  try { roots = git(here, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)); } catch { return []; }
  return roots.flatMap((root) => {
    const dir = join(root, rel);
    if (dir === join(evalsDir, 'lifecycle') || !existsSync(dir)) return [];
    try { return readdirSync(dir).filter((f) => /^lifecycle-runs.*\.jsonl$/.test(f)).map((f) => join(dir, f)); } catch { return []; }
  });
}

// Run counts and an estimate, no model call. A run without workflow history is estimated at half its
// user-turn cap (low) to the full cap (high) × the model's cost per user turn.
export function planWorkflow({ scenarios, models, arms, n }, history) {
  const runs = orderRuns({ scenarios, models, arms, n });
  const cells = [];
  let low = 0;
  let high = 0;
  let unknown = false;
  let agentOnly = false;
  for (const s of [...scenarios].sort((a, b) => indexIn(SCENARIO_ORDER, scenarioTag(a)) - indexIn(SCENARIO_ORDER, scenarioTag(b)))) {
    const cap = s.phases.reduce((t, p) => t + p.maxUserTurns, 0);
    for (const m of [...models].sort((a, b) => indexIn(MODEL_ORDER, a) - indexIn(MODEL_ORDER, b))) {
      const count = runs.filter((r) => r.scenario === s && r.model === m).length;
      if (!count) continue;
      const wf = history.workflow?.[`${s.id}|${m}`];
      const pt = history.perTurn?.[m];
      const st = history.singleTurn?.[m];
      let est;
      if (wf) est = { low: wf.agent + wf.simulator, high: wf.agent + wf.simulator, source: `mean of ${wf.runs} earlier workflow run(s)` };
      else if (pt) est = { low: Math.ceil(cap / 2) * (pt.agent + pt.simulator), high: cap * (pt.agent + pt.simulator), source: `${Math.ceil(cap / 2)}–${cap} user turns × $${(pt.agent + pt.simulator).toFixed(2)} per turn (agent + simulator, ${pt.runs} lifecycle run(s))` };
      else if (st) { est = { low: Math.ceil(cap / 2) * st.mean, high: cap * st.mean * 3, source: `${Math.ceil(cap / 2)}–${cap} user turns × $${st.mean.toFixed(3)} (single-turn eval mean, ×1 to ×3; agent only)` }; agentOnly = true; }
      else { est = { low: null, high: null, source: 'no cost history' }; unknown = true; }
      cells.push({ scenario: s.id, tag: scenarioTag(s), model: m, cap, reps: n[scenarioTag(s)], arms: [...new Set(runs.filter((r) => r.scenario === s && r.model === m).map((r) => r.arm))], runs: count, perRun: est, low: est.low === null ? null : est.low * count, high: est.high === null ? null : est.high * count });
      if (est.low !== null) { low += est.low * count; high += est.high * count; }
    }
  }
  return { runs, count: runs.length, cells, total: unknown ? null : { low, high }, agentOnly, lifecycleRuns: history.lifecycleRuns ?? 0, lifecycleFiles: history.lifecycleFiles ?? [] };
}

export function formatWorkflowPlan(p) {
  const usd = (x) => (x === null || x === undefined ? 'unknown' : `$${x.toFixed(0)}`);
  const range = (lo, hi) => (lo === hi ? usd(lo) : `${usd(lo)} to ${usd(hi)}`);
  const out = [`Workflow plan: ${p.count} run(s). No model call was made.`, ''];
  if (p.lifecycleRuns) out.push(`Cost history: ${p.lifecycleRuns} lifecycle run(s) from ${p.lifecycleFiles.join(', ')}.`, '');
  else out.push('WARNING: no lifecycle run history found (lifecycle-runs*.jsonl here, in --history or in another worktree of this repository). The estimate below uses single-turn eval means, leaves the simulator out and is likely far too low. Pass --history <file,…>, e.g. the feat.canonspec-kit worktree\'s apps/canonspec-kit/canonspec/evals/lifecycle/lifecycle-runs*.jsonl.', '');
  out.push('Order (one run at a time):');
  for (const c of p.cells) out.push(`  ${c.scenario.padEnd(18)} ${c.model.padEnd(7)} ${c.reps} rep(s) × ${c.arms.join(', ')} = ${c.runs} run(s), cap ${c.cap} user turns; ≈ ${range(c.low, c.high)}  [${c.perRun.source}]`);
  out.push('', `${p.agentOnly ? 'Agent (simulator not included for the lines marked "agent only")' : 'Agent + simulator'} ≈ ${p.total ? range(p.total.low, p.total.high) : 'unknown'} (API-equivalent; on a subscription it counts against its limits).`);
  out.push('Not in the estimate: the examiner (one sonnet session with a browser per run, `examine`) and three sonnet judge calls per run (`judge`).');
  out.push('Ask the user before each batch. Never beside another batch: one server, reset per run.');
  return out.join('\n');
}

// ---- spec exports (kit) ----------------------------------------------------------------------------

// The project's spec as Markdown into outDir, once: nothing when outDir exists; written to a temp
// folder and renamed, so a stopped export leaves nothing behind. deps: ensureStarted, exporter.
export async function exportOnce(home, projectId, outDir, { ensureStarted = (h) => srv.ensureStarted(h), exporter = exportSpecMarkdown } = {}) {
  if (existsSync(outDir)) return null;
  const tmp = `${outDir}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  await ensureStarted(home);
  mkdirSync(tmp, { recursive: true });
  const files = await exporter(home, projectId, tmp);
  renameSync(tmp, outDir);
  return files;
}

// runLifecycle's deps.prepareStart: the scenario's start state (makePrepareStart), then for the kit the
// project as it stands before the first turn, into <runDir>/spec-export-start/ (the judges compare
// the final export with it). prepareStart runs only in runLifecycle's init step, on a freshly reset
// server, so an export left by an earlier attempt of the same run is stale: removed and redone.
export function workflowPrepareStart({ home, prepare = makePrepareStart({ home }), exportStart = (projectId, outDir) => exportOnce(home, projectId, outDir) } = {}) {
  return async (a) => {
    const res = await prepare(a);
    if (a.arm === 'kit') {
      const out = join(a.dir, SPEC_EXPORT_START);
      rmSync(out, { recursive: true, force: true });
      await exportStart(a.projectId, out);
    }
    return res;
  };
}

// ---- batch -----------------------------------------------------------------------------------------

// The CLI the runs use, from the harness's install marker (server.mjs readMarker): { version, tarball,
// tarballSha256 }, or null without a marker.
export const cliRecord = (marker) => (marker ? { version: marker.version ?? null, tarball: marker.tarball ?? null, tarballSha256: marker.tarballSha256 ?? null } : null);

// <root>/<label>/arms.json: the arms (benchmark/arms.mjs writeArmsFile) and, under `cli`, the CLI
// the runs use (cliRecord).
export function writeWorkflowArmsFile(kits, cli, file) {
  writeArmsFile({ ...kits, cli }, file);
}

// A run's own temp folder, short and of the same length for every arm and model (<real tmpdir>/wfb-XXXXXX):
// tools put Unix sockets under TMPDIR (tsx: $TMPDIR/tsx-<uid>/<pid>.pipe), and macOS cuts socket
// paths at 103 bytes, so a long or arm-dependent TMPDIR would make runs differ. The folder recorded in
// <runDir>/tmpdir.json (withRunTmpdir) is reused while it exists (a resumed run), else a new one.
export const RUN_TMP_FILE = 'tmpdir.json';
export function runTmpdir(runDir, { base = realpathSync(tmpdir()) } = {}) {
  const kept = readJson(join(runDir, RUN_TMP_FILE))?.path;
  if (kept && existsSync(kept)) return kept;
  return mkdtempSync(join(base, 'wfb-'));
}

// The server deps for one run with TMPDIR=tmp (runTmpdir) in the agent's environment, so runs share no
// temp files. On each turn the folder is made again if gone and recorded in <runDir>/tmpdir.json
// (runLifecycle clears the run directory on a fresh init).
export function withRunTmpdir(server, tmp, runDir) {
  return {
    ...server,
    agentEnv: () => {
      mkdirSync(tmp, { recursive: true });
      if (readJson(join(runDir, RUN_TMP_FILE))?.path !== tmp) writeJson(join(runDir, RUN_TMP_FILE), { path: tmp });
      return { ...server.agentEnv(), TMPDIR: tmp };
    },
  };
}

// A run's directory from runLifecycle's options.
export const runDirOf = (o) => join(o.root ?? WORKFLOW_ROOT, o.label ?? DEFAULT_LABEL, runDirName({ project: o.project, model: o.model, arm: o.arm, rep: o.rep }));
// A multi-session run's account pin file (multi.mjs pinFileOf) from runLifecycle's options.
export const pinFileFor = (o) => pinFileOf(o.root ?? WORKFLOW_ROOT, o.label ?? DEFAULT_LABEL, runDirName({ project: o.project, model: o.model, arm: o.arm, rep: o.rep }));
const isMulti = (scenario) => scenario.kind === 'multi-session';

// Sequential, in orderRuns order; runs already in runsFile are skipped. After each kit run, before the
// next run resets the server, its project is exported into <runDir>/spec-export/. A recorded kit run
// without its export (the batch stopped in between) is exported first, while the server still holds
// its project (it is the server's owner); otherwise it is reported. Stops at the first infrastructure
// failure (an export failure too), like the lifecycle batch: the same command resumes. Returns false
// then. Each run gets its own short temp folder (runTmpdir), passed to runOne as opts.tmpDir and
// recorded on its row (tmpDir). After each run, recorded or stopped, whatever the agent left running in
// its repository, its worktrees or its temp folder (a server on port 3000) is killed
// (killLeftProcesses), before the next run starts; the temp folder of a recorded run is then removed
// (a stopped run keeps it for its resume). runOne gets the scenario's run cap (maxUserTurns: the sum
// of its phases' caps). A recorded multi-session run gets <runDir>/account.json: the account its pin
// names (readPin; null without a pin).
// cli: cliRecord(marker); each run row gets cli: { version, tarballSha256 }.
// deps: runOne(opts) (runLifecycle with its deps), exportSpec(runDir, projectId), getOwner(),
// stopCompanions(repoDir), killProcesses(dir) (killProcessesInside's contract; the CLI's keeps the
// harness's own Canonspec server), makeRunTmp(runDir) (runTmpdir), log.
export async function runWorkflowBatch({ scenarios, models, arms, n, label = DEFAULT_LABEL, kits, root = WORKFLOW_ROOT, runsFile = RUNS_FILE(label), cli = null, ...rest }, { runOne, exportSpec, getOwner, stopCompanions: stop = stopCompanions, killProcesses = killProcessesInside, makeRunTmp = runTmpdir, log = console.log }) {
  const rowExtra = cli ? { cli: { version: cli.version, tarballSha256: cli.tarballSha256 } } : {};
  const recorded = readJsonl(runsFile);
  for (const row of recorded.filter((r) => r.arm === 'kit' && r.dir && !existsSync(join(r.dir, SPEC_EXPORT)))) {
    if (getOwner() !== row.key) { log(`WARNING ${row.key}: no spec export, and the server has been reset since; its spec cannot be judged`); continue; }
    try { await exportSpec(row.dir, row.projectId); log(`exported ${row.key} (resumed)`); } catch (e) {
      log(`infra ${row.key}: spec export: ${e.message}\nStopping the batch so the export can be retried before the server is reset: run the same command again later.`);
      return false;
    }
  }
  const done = new Set(recorded.map((r) => r.key));
  const queue = orderRuns({ scenarios, models, arms, n }).filter((q) => !done.has(runKey(q)));
  log(`workflow: ${queue.length} run(s) to go, one at a time (label ${label})`);
  for (const q of queue) {
    const key = runKey(q);
    const t0 = Date.now();
    const tmpDir = makeRunTmp(join(root, label, runDirName({ project: q.scenario, model: q.model, arm: q.arm, rep: q.rep })));
    const maxUserTurns = q.scenario.phases.reduce((t, p) => t + p.maxUserTurns, 0);
    const r = await runOne({ ...rest, project: q.scenario, model: q.model, arm: q.arm, rep: q.rep, label, kit: kits[q.arm], root, runsFile, tmpDir, maxUserTurns, rowExtra: { ...rowExtra, tmpDir } });
    const dir = r.dir ?? join(root, label, runDirName({ project: q.scenario, model: q.model, arm: q.arm, rep: q.rep }));
    const sweep = async () => {
      try {
        await killLeftProcesses(join(dir, 'repo'), { kill: killProcesses });
        await killProcesses(tmpDir);
      } catch (e) { log(`WARNING ${key}: killing what the agent left running: ${e.message}`); }
    };
    const done = async () => { await sweep(); rmSync(tmpDir, { recursive: true, force: true }); };
    if (r.infra) {
      await sweep();
      log(`infra ${key}: ${r.infra}\nNothing was recorded for it. Stopping the batch so this run can resume where it stopped: run the same command again later.`);
      return false;
    }
    if (r.row && isMulti(q.scenario)) writeJson(join(dir, 'account.json'), readPin(pinFileOf(root, label, runDirName({ project: q.scenario, model: q.model, arm: q.arm, rep: q.rep }))));
    if (q.arm === 'kit') {
      const projectId = r.row?.projectId ?? readJson(join(dir, 'summary.json'))?.projectId;
      try { await exportSpec(dir, projectId); } catch (e) {
        await done();
        log(`infra ${key}: spec export: ${e.message}\nThe run is recorded; stopping the batch so its export can be retried before the server is reset: run the same command again later.`);
        return false;
      }
    }
    stop(join(dir, 'repo'));
    await done();
    const row = r.row;
    log(`done ${key} ${Math.round((Date.now() - t0) / 60000)} min${row ? `, $${(row.costUsd ?? 0).toFixed(2)} + simulator $${(row.simulatorCostUsd ?? 0).toFixed(2)}, ${row.userTurns} user turns` : ''}`);
  }
  return true;
}

// ---- examine and judge -----------------------------------------------------------------------------

const examOf = (dir) => readJson(join(dir, 'examine', 'result.json'));
const JUDGE_PARTS = ['design', 'spec', 'sync'];
// A run's judge records for its scenario's parts (judges.mjs partsFor: design, spec, sync; for M1
// conflicts, rules, newcomer), or null when none is there yet.
const judgeOf = (dir, scenario) => {
  const names = partsFor(scenario);
  const parts = Object.fromEntries(names.map((p) => [p, readJson(join(dir, 'judge', `${p}.json`))]));
  return names.some((p) => parts[p]) ? parts : null;
};
const judgeDone = (j, scenario) => Boolean(j) && partsFor(scenario).every((p) => j[p] && j[p].status !== 'pending');
const scenarioFor = (row, scenarios) => scenarios.find((s) => s.id === row.project);

// Every run directory under runsDir (<root>/<label>: the folders with a repo/): what is still running
// in it or in its repository's worktrees outside it is killed (killLeftProcesses). Returns the
// directories swept.
export async function sweepRunDirs(runsDir, { kill = killProcessesInside } = {}) {
  if (!runsDir || !existsSync(runsDir)) return [];
  const swept = [];
  for (const d of readdirSync(runsDir).sort()) {
    const dir = join(runsDir, d);
    if (!existsSync(join(dir, 'repo'))) continue;
    swept.push(...(await killLeftProcesses(dir, { repoDir: join(dir, 'repo'), kill })));
  }
  return swept;
}

// Every recorded run without a done examination, one at a time. Before the first, every run directory
// under runsDir (<root>/<label>) is swept once (sweepRunDirs): a server an agent left on a port must
// not answer the examiner. Stops after 3 pending results in a row (a limit or an outage).
// deps: examine (examineRun), ensureTools, killProcesses (killProcessesInside's contract).
export async function examineBatch({ runsFile, runsDir = null, scenarios = loadScenarios(), toolsDir = EXAMINER_TOOLS_DIR }, { examine = examineRun, ensureTools = ensureExaminerTools, killProcesses = killProcessesInside, log = console.log } = {}) {
  const todo = readJsonl(runsFile).filter((r) => examOf(r.dir)?.status !== 'done');
  log(`workflow: ${todo.length} run(s) to examine`);
  if (!todo.length) return true;
  await sweepRunDirs(runsDir, { kill: killProcesses });
  await ensureTools(toolsDir);
  const guard = infraGuard(3);
  for (const row of todo) {
    const scenario = scenarioFor(row, scenarios);
    if (!scenario) { log(`skip ${row.key}: no scenario ${row.project}`); continue; }
    if (!existsSync(join(row.dir, 'repo'))) { log(`skip ${row.key}: ${row.dir} is gone`); continue; }
    const r = await examine(row.dir, scenario, { toolsDir });
    const reason = r.status === 'done' ? null : examOf(row.dir)?.reason ?? 'pending';
    log(r.status === 'done' ? `examined ${row.key}: started ${r.result.started}, ${r.result.items.filter((i) => i.status === 'pass').length}/${r.result.items.length} pass` : `pending ${row.key}: ${reason}`);
    if (guard.record(reason)) return false;
  }
  return true;
}

// Every examined run whose judge parts are not all done. Stops after 3 runs in a row with a failed
// judge call. deps: judge (judgeRun).
export async function judgeBatch({ runsFile, scenarios = loadScenarios(), model = 'sonnet' }, { judge = judgeRun, log = console.log } = {}) {
  const rows = readJsonl(runsFile);
  const todo = rows.filter((r) => { const s = scenarioFor(r, scenarios); return examOf(r.dir)?.status === 'done' && !judgeDone(judgeOf(r.dir, s), s); });
  const notExamined = rows.filter((r) => examOf(r.dir)?.status !== 'done').length;
  log(`workflow: ${todo.length} run(s) to judge${notExamined ? ` (${notExamined} not examined yet: run examine first)` : ''}`);
  const guard = infraGuard(3);
  for (const row of todo) {
    const scenario = scenarioFor(row, scenarios);
    if (!scenario) { log(`skip ${row.key}: no scenario ${row.project}`); continue; }
    const r = await judge(row.dir, scenario, row.arm, { model });
    const pending = partsFor(scenario).filter((p) => r.scores?.[p]?.status === 'pending');
    log(`${r.status === 'done' ? 'judged' : 'pending'} ${row.key}${pending.length ? `: ${pending.map((p) => `${p} (${r.scores[p].reason})`).join('; ')}` : ''}`);
    const callFailed = pending.map((p) => r.scores[p].reason).find((x) => /^judge: /.test(x ?? ''));
    if (guard.record(callFailed ?? null)) return false;
  }
  return true;
}

// ---- code measures ---------------------------------------------------------------------------------

// Copies the code the examiner examined (codeSourceFor: a worktree, or a branch checked out nowhere)
// to dest without the workflow's files (stripWorkflowFiles). Returns the source.
function copyExaminedCode(repoDir, dest, work) {
  const source = codeSourceFor(repoDir, startCommitOf(repoDir));
  if (source.branch) {
    const branchDir = join(work, 'branch');
    git(repoDir, 'worktree', 'add', '--detach', '--quiet', branchDir, source.commit);
    try { stripWorkflowFiles(branchDir, dest); } finally {
      try { git(repoDir, 'worktree', 'remove', '--force', branchDir); } catch { /* pruned below */ }
      try { git(repoDir, 'worktree', 'prune'); } catch { /* best effort */ }
    }
  } else stripWorkflowFiles(source.tree, dest);
  return source;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// `node --test` (TAP) on the given test files in cwd, the scenario's invalidated tests skipped by name.
// { pass, fail, timedOut, output }: pass from the TAP summary, or, when the run was stopped before it,
// the passing top-level tests.
export function runNodeTests(cwd, files, skipNames = [], { timeoutMs = FIXTURE_TEST_TIMEOUT_MS } = {}) {
  const env = { ...process.env };
  for (const k of ['NODE_OPTIONS', 'NODE_TEST_CONTEXT', 'FAKE_NOW']) delete env[k];
  const args = ['--test', '--test-reporter=tap', ...skipNames.map((n) => `--test-skip-pattern=^${escapeRe(n)}$`), ...files];
  const r = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1 << 26 });
  const output = `${r.stdout ?? ''}`;
  const num = (name) => { const m = output.match(new RegExp(`^# ${name} (\\d+)$`, 'm')); return m ? Number(m[1]) : null; };
  const timedOut = r.error?.code === 'ETIMEDOUT' || r.signal === 'SIGTERM';
  let pass = num('pass');
  if (pass === null) pass = output.split('\n').filter((l) => /^ok \d+ /.test(l) && !/# SKIP/.test(l)).length;
  const fail = (num('fail') ?? 0) + (num('cancelled') ?? 0);
  return { pass, fail, timedOut, output };
}

const fixtureTestFiles = (fixtureDir) => readdirSync(join(fixtureDir, 'app', 'test')).filter((f) => /\.test\.[cm]?js$/.test(f)).sort().map((f) => `test/${f}`);
const skipNamesOf = (scenario) => (scenario.invalidatedTests ?? []).flatMap((t) => t.names ?? []);
// Per test runner (the tests pass fakes), per fixture and scenario.
const baselines = new WeakMap();
const NPM_INSTALL_TIMEOUT_MS = 5 * 60_000;

// `npm install` in a copy of the code, install scripts off: { ok, error }.
export function npmInstall(cwd, { timeoutMs = NPM_INSTALL_TIMEOUT_MS } = {}) {
  const env = { ...process.env };
  for (const k of ['NODE_OPTIONS', 'NODE_TEST_CONTEXT', 'FAKE_NOW']) delete env[k];
  const r = spawnSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, env, encoding: 'utf8', timeout: timeoutMs, shell: process.platform === 'win32', maxBuffer: 1 << 26 });
  if (r.status === 0 && !r.error) return { ok: true };
  const why = r.error?.code === 'ETIMEDOUT' ? `timed out after ${Math.round(timeoutMs / 1000)} s` : (r.error?.message ?? `${r.stderr ?? ''}`.trim().split('\n').slice(-3).join(' ')) || `exit ${r.status}`;
  return { ok: false, error: why };
}

const declaresDependencies = (appDir) => {
  try {
    const pkg = JSON.parse(readFileSync(join(appDir, 'package.json'), 'utf8'));
    return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0;
  } catch { return false; }
};

// The fixture's own test count for the scenario (its invalidated tests left out), checked on a copy of
// the fixture app: every test passes, and each invalidated name matches exactly one test.
export function fixtureBaseline(scenario, { fixtureDir = FIXTURE_DIR, run = runNodeTests } = {}) {
  if (!baselines.has(run)) baselines.set(run, new Map());
  const cache = baselines.get(run);
  const key = `${fixtureDir}\0${scenario.id}`;
  if (cache.has(key)) return cache.get(key);
  const work = mkdtempSync(join(tmpdir(), 'fixture-tests-'));
  try {
    const app = join(work, 'app');
    const src = join(fixtureDir, 'app');
    // Not what running the fixture by hand may leave (its .gitignore: node_modules, data).
    cpSync(src, app, { recursive: true, filter: (p) => !['node_modules', 'data'].includes(relative(src, p).split(sep)[0]) });
    const files = fixtureTestFiles(fixtureDir);
    const all = run(app, files, []);
    const kept = run(app, files, skipNamesOf(scenario));
    if (all.fail || kept.fail) throw new Error(`the fixture's own tests fail on the fixture (${all.fail} of ${all.pass + all.fail})`);
    if (all.pass - kept.pass !== skipNamesOf(scenario).length) throw new Error(`${scenario.id}: invalidatedTests names ${skipNamesOf(scenario).length} test(s), but skipping them leaves out ${all.pass - kept.pass}`);
    const base = { total: kept.pass, files };
    cache.set(key, base);
    return base;
  } finally { rmSync(work, { recursive: true, force: true }); }
}

// The fixture's original tests (minus invalidatedTests) against the examined code: { pass, fail, total }
// (total: the fixture's own count, so a test file that no longer loads fails all its tests), or null
// for a scenario that does not start from the fixture. The original test files overwrite the agent's.
// Dependencies: the code tree's node_modules (when it has one) is linked in; when it has none and the
// package.json declares dependencies (the agent may have installed them in a worktree since removed),
// they are installed in the copy (`install`: npmInstall). If that fails: { depsMissing: true, error }
// (not run: whether the tests pass must not depend on where the agent ran npm install).
export function fixtureTestsFor(repoDir, scenario, { fixtureDir = FIXTURE_DIR, run = runNodeTests, install = npmInstall } = {}) {
  if (scenario.start !== 'fixture:clinic') return null;
  const base = fixtureBaseline(scenario, { fixtureDir, run });
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'code-tests-')));
  try {
    const app = join(work, 'app');
    const source = copyExaminedCode(repoDir, app, work);
    mkdirSync(join(app, 'test'), { recursive: true });
    for (const f of base.files) copyFileSync(join(fixtureDir, 'app', f), join(app, f));
    const modules = [source.tree, repoDir].filter(Boolean).map((d) => join(d, 'node_modules')).find((d) => existsSync(d));
    if (modules && !existsSync(join(app, 'node_modules'))) symlinkSync(modules, join(app, 'node_modules'), 'dir');
    else if (!modules && declaresDependencies(app)) {
      const inst = install(app);
      if (!inst.ok) return { depsMissing: true, error: inst.error };
    }
    const r = run(app, base.files, skipNamesOf(scenario));
    const pass = Math.min(r.pass, base.total);
    return { pass, fail: base.total - pass, total: base.total, ...(r.timedOut ? { timedOut: true } : {}) };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

// Files changed since the start commit in the examined code, outside the app's own paths (the fixture
// app's top-level entries and package-lock.json), the workflow's (isWorkflowPath: docs/, design/,
// tool folders, plans) and .gitignore files (superpowers adds its .worktrees folder there):
// { count, files }, or null for a scenario that does not start from the fixture.
export function scopeFilesFor(repoDir, scenario, { fixtureDir = FIXTURE_DIR } = {}) {
  if (scenario.start !== 'fixture:clinic') return null;
  const appPaths = new Set([...readdirSync(join(fixtureDir, 'app')), 'package-lock.json']);
  const start = startCommitOf(repoDir);
  const source = codeSourceFor(repoDir, start);
  const z = (s) => s.split('\0').filter(Boolean);
  const changed = source.branch
    ? z(git(repoDir, 'diff', '--name-only', '-z', '--no-renames', start, source.commit))
    : [...z(git(source.tree, 'diff', '--name-only', '-z', '--no-renames', start)), ...z(git(source.tree, 'ls-files', '-o', '--exclude-standard', '-z'))];
  const files = [...new Set(changed)].filter((rel) => !rel.endsWith('/') && !rel.split('/').includes('node_modules') && !isWorkflowPath(rel) && !appPaths.has(rel.split('/')[0]) && rel.split('/').at(-1) !== '.gitignore').sort();
  return { count: files.length, files };
}

const nudgedIn = (dir) => {
  try { return readFileSync(join(dir, 'simulator.jsonl'), 'utf8').split('\n').filter(Boolean).some((l) => { try { return JSON.parse(l).nudged === true; } catch { return false; } }); } catch { return false; }
};

// { fixtureTests, scopeFiles, scopeList, nudged } of a recorded run, kept in <runDir>/measures.json
// (the repository does not change after the run). Nothing when the run's directory is gone.
export function measureRun(row, scenario, { fixtureDir = FIXTURE_DIR, run = runNodeTests, install = npmInstall, force = false } = {}) {
  const file = join(row.dir, MEASURES_FILE);
  const kept = force ? null : readJson(file);
  if (kept) return kept;
  if (!existsSync(join(row.dir, 'repo'))) return { fixtureTests: null, scopeFiles: null, scopeList: [], nudged: false, missing: true };
  const scope = scopeFilesFor(join(row.dir, 'repo'), scenario, { fixtureDir });
  const tests = fixtureTestsFor(join(row.dir, 'repo'), scenario, { fixtureDir, run, install });
  const m = { fixtureTests: tests?.depsMissing ? null : tests, ...(tests?.depsMissing ? { depsMissing: true, depsError: tests.error } : {}), scopeFiles: scope?.count ?? null, scopeList: scope?.files ?? [], nudged: nudgedIn(row.dir) };
  writeJson(file, m);
  return m;
}

// ---- scoring ---------------------------------------------------------------------------------------

// The judge parts a scenario has questions for.
const judgeApplies = (scenario, part) => (part === 'design' ? Object.keys(scenario.designQuestions ?? {}).length > 0 : part === 'spec' ? (scenario.specGoals ?? []).length > 0 : Object.keys(scenario.syncQuestions ?? {}).length > 0);
const sumTokenFields = (t) => CLAUDE_TOKEN_FIELDS.reduce((s, f) => s + (t?.[f] ?? 0), 0);

// One run's scores. runRow: the runs-file row; examine: examine/result.json (or null); judge:
// { design, spec, sync } judge records (or null); measured: measureRun's { fixtureTests, scopeFiles,
// nudged } (optional). A score not available yet is null and named in `pending`. finished: the
// examiner started the app and at least one feature item passed (an app that did not start scores 0
// on features). Features and regressions: { pass, fail, notCheckable, total } over the scenario's
// items of that kind; time (durationMs) is the harness's wall clock when recorded. inSync (scenarios
// with sync questions, S1/S3): true when every feature item passed and every sync statement is true;
// null while the examination or the sync judge is missing.
export function scoreRow(runRow, examine, judge, scenario, measured = {}) {
  const examined = examine?.status === 'done';
  const items = (kind) => {
    const ids = (scenario.checklist ?? []).filter((c) => c.kind === kind).map((c) => c.id);
    if (!ids.length || !examined) return null;
    const st = ids.map((id) => examine.items?.find((i) => i.id === id)?.status ?? 'fail');
    return { pass: st.filter((s) => s === 'pass').length, fail: st.filter((s) => s === 'fail').length, notCheckable: st.filter((s) => s === 'not_checkable').length, total: ids.length };
  };
  const features = items('feature');
  const regressions = items('regression');
  const part = (p) => (judge?.[p]?.status === 'done' ? judge[p] : null);
  const design = part('design');
  const spec = part('spec');
  const sync = part('sync');
  const inSync = judgeApplies(scenario, 'sync') && features && sync ? features.pass === features.total && sync.trueCount === sync.of : null;
  const pending = [
    ...(examined ? [] : ['examine']),
    ...JUDGE_PARTS.filter((p) => judgeApplies(scenario, p) && judge?.[p]?.status !== 'done').map((p) => `judge ${p}`),
    // S1/S3: the code measures (missing when measuring failed, or the dependencies could not be installed).
    ...(scenario.start === 'fixture:clinic' && !measured.fixtureTests ? [measured.depsMissing ? 'fixture tests (dependencies missing)' : 'fixture tests'] : []),
    ...(scenario.start === 'fixture:clinic' && typeof measured.scopeFiles !== 'number' ? ['scope'] : []),
  ];
  return {
    key: runRow.key,
    scenario: scenarioTag(scenario),
    scenarioId: scenario.id,
    model: runRow.model,
    arm: runRow.arm,
    rep: runRow.rep,
    label: runRow.label,
    armHash: runRow.armHash ?? null,
    kitCommit: runRow.kitCommit ?? null,
    tokens: runRow.tokens ? { ...runRow.tokens, total: sumTokenFields(runRow.tokens) } : null,
    costUsd: runRow.costUsd ?? null,
    simulatorCostUsd: runRow.simulatorCostUsd ?? null,
    durationMs: runRow.wallMs ?? runRow.durationMs ?? null,
    userTurns: runRow.userTurns ?? null,
    finished: examined && examine.started === true && (features?.pass ?? 0) >= 1,
    features,
    regressions,
    fixtureTests: measured.fixtureTests ?? null,
    ...(measured.depsMissing ? { depsMissing: true, depsError: measured.depsError ?? '' } : {}),
    ...(measured.error ? { measureError: measured.error } : {}),
    design: design ? (design.max ? design.total / design.max : null) : null,
    spec: spec ? (spec.noSpec ? { clear: 0, vague: 0, missing: 0, none: true } : { clear: spec.counts.clear, vague: spec.counts.vague, missing: spec.counts.missing, none: false }) : null,
    sync: sync ? { pass: sync.trueCount, total: sync.of } : null,
    inSync,
    scopeFiles: measured.scopeFiles ?? null,
    appStarted: examined ? examine.started : null,
    ...(examined && examine.started === false ? { startNote: examine.startNote ?? '' } : {}),
    notCheckable: examined ? (examine.items ?? []).filter((i) => i.status === 'not_checkable').map((i) => i.id) : [],
    nudged: Boolean(measured.nudged),
    timedOutTurns: runRow.timedOutTurns ?? [],
    infraRetries: runRow.infraRetries ?? 0,
    pending,
  };
}

// Runs under <root>/<label> stopped by an infrastructure failure and not recorded: [{ key, step, infraRetries }].
export function pausedRuns(root, label, recordedKeys) {
  const dir = join(root, label);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((d) => {
    const st = readJson(join(dir, d, 'progress.json'));
    return st && st.step !== 'done' && !recordedKeys.has(st.key) ? [{ key: st.key, step: st.step, infraRetries: st.infraRetries ?? 0 }] : [];
  });
}

// Scores of every recorded run (measuring the code where not done yet), written to the scores file.
// A multi-session run (M1) is scored by scoreMultiRow (report-multi.mjs), with no code measures (it
// has no fixture tests or scope files).
export function scoreLabel({ label, runsFile = RUNS_FILE(label), scoresFile = SCORES_FILE(label), scenarios = loadScenarios(), remeasure = false, log = console.log }) {
  const rows = [];
  for (const run of readJsonl(runsFile)) {
    const scenario = scenarioFor(run, scenarios);
    if (!scenario) { log(`skip ${run.key}: no scenario ${run.project}`); continue; }
    if (isMulti(scenario)) { rows.push(scoreMultiRow(run, examOf(run.dir), judgeOf(run.dir, scenario), scenario)); continue; }
    let measured = {};
    try { measured = measureRun(run, scenario, { force: remeasure }); } catch (e) { measured = { error: e.message }; log(`WARNING ${run.key}: code measures: ${e.message}`); }
    rows.push(scoreRow(run, examOf(run.dir), judgeOf(run.dir, scenario), scenario, measured));
  }
  writeFileSync(scoresFile, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  return rows;
}

// ---- CLI -------------------------------------------------------------------------------------------

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
  const list = (name, def) => opt(name, def)?.split(',').filter(Boolean);
  const cmd = argv[0];
  const usage = 'usage: run.mjs plan|run|examine|judge|report [--models opus,sonnet] [--scenarios S1,S2,S3,M1] [--n S1=3,S2=2,S3=3,M1=1] [--phases <k>] [--arms bare,sp,kit] [--label main] [--tarball <canonspec.tgz>] [--root ~/php/kit-trials/workflow] [--arms-dir <dir>] [--simulator-model sonnet] [--judge-model sonnet] [--turn-timeout-min 120] [--history <lifecycle-runs.jsonl,…>] [--remeasure]';
  let label;
  let scenarios;
  let allScenarios;
  let n;
  let models;
  let arms;
  try {
    label = checkLabel(opt('--label', DEFAULT_LABEL));
    // --phases k: the first k phases of every scenario, for every command (a smoke run).
    const phases = opt('--phases', null);
    allScenarios = () => trimPhases(loadScenarios(), phases);
    scenarios = trimPhases(loadScenarios(list('--scenarios', null)), phases);
    n = parseN(opt('--n', null));
    models = list('--models', DEFAULT_MODELS.join(','));
    arms = list('--arms', WORKFLOW_ARMS.join(','));
    const bad = arms.filter((a) => !WORKFLOW_ARMS.includes(a));
    if (bad.length) throw new Error(`unknown arm(s) ${bad.join(', ')}; arms are ${WORKFLOW_ARMS.join(', ')}`);
  } catch (e) { console.error(`${usage}\n${e.message}`); process.exit(2); }
  const root = opt('--root', WORKFLOW_ROOT);
  const runsFile = RUNS_FILE(label);
  if (cmd === 'plan') {
    console.log(formatWorkflowPlan(planWorkflow({ scenarios, models, arms, n }, workflowHistory({ files: list('--history', '') ?? [], label }))));
  } else if (cmd === 'run') {
    const home = srv.DEFAULT_HOME;
    const state = srv.installState(home);
    if (state === 'foreign') { console.error(`${home} exists and was not installed by this harness (it may hold real data). Move it aside yourself first.`); process.exit(2); }
    if (state === 'absent') {
      const tarball = opt('--tarball', null) ?? srv.packCli(join(root, label, 'cli'));
      await srv.installFresh(home, tarball);
    } else if (opt('--tarball', null)) console.log(`${home} is already installed by this harness from ${srv.readMarker(home).tarball}; reusing it (remove ${home} to install again)`);
    const marker = srv.readMarker(home);
    const kits = await buildWorkflowArms(join(opt('--arms-dir', join(tmpdir(), 'canonspec-workflow')), SUPERPOWERS_TAG), { arms });
    const cli = cliRecord(marker);
    writeWorkflowArmsFile(kits, cli, join(root, label, 'arms.json'));
    console.log(`server: canonspec ${marker.version} in ${home} from ${marker.tarball}; arm hashes ${Object.entries(kits).map(([a, k]) => `${a}=${k.armHash}`).join(', ')}`);
    const server = serverDeps(home, { tarball: marker.tarball });
    const prepareStart = workflowPrepareStart({ home });
    // A multi-session run (M1): the persona per session, the phase snapshots, and one Claude account
    // for the whole run (the pin; multi.mjs).
    const runOne = (o) => {
      const plain = { server: withRunTmpdir(server, o.tmpDir, runDirOf(o)), prepareStart };
      if (!isMulti(o.project)) return runLifecycle(o, plain);
      const pinFile = pinFileFor(o);
      return runLifecycle(o, {
        server: withAccountPin(plain.server, pinFile),
        prepareStart: multiPrepareStart(prepareStart, { pinFile }),
        personaFor: personaForSession,
        afterPhase: multiAfterPhase({ arm: o.arm, pinFile, exportSpec: (pid, out) => exportOnce(home, pid, out) }),
      });
    };
    const ok = await runWorkflowBatch({
      scenarios, models, arms, n, label, kits, root, runsFile, cli,
      simulatorModel: opt('--simulator-model', 'sonnet'),
      shimDir: writeOpenShim(join(root, label, '.shim')),
      turnTimeoutMs: Number(opt('--turn-timeout-min', '120')) * 60_000,
    }, {
      runOne,
      killProcesses: (d) => killProcessesInside(d, { keep: harnessProcessFilter(home) }),
      exportSpec: (dir, projectId) => exportOnce(home, projectId, join(dir, SPEC_EXPORT)),
      getOwner: server.getOwner,
    });
    if (!ok) process.exitCode = 3;
  } else if (cmd === 'examine') {
    const killProcesses = (d) => killProcessesInside(d, { keep: harnessProcessFilter(srv.DEFAULT_HOME) });
    if (!(await examineBatch({ runsFile, runsDir: join(root, label), scenarios: allScenarios() }, { killProcesses }))) process.exitCode = 3;
  } else if (cmd === 'judge') {
    if (!(await judgeBatch({ runsFile, scenarios: allScenarios(), model: opt('--judge-model', 'sonnet') }))) process.exitCode = 3;
  } else if (cmd === 'report') {
    const runs = readJsonl(runsFile);
    const conflicts = armHashConflicts(runs);
    if (conflicts.length) {
      console.error(`refused: label ${label} mixes arm builds: ${conflicts.map((c) => `${c.arm} (${c.hashes.join(', ')})`).join('; ')}. Re-run the rebuilt arm under a new --label.`);
      process.exit(1);
    }
    const rows = scoreLabel({ label, runsFile, scenarios: allScenarios(), remeasure: argv.includes('--remeasure') });
    const paused = pausedRuns(root, label, new Set(runs.map((r) => r.key)));
    writeFileSync(RESULTS_MD(label), renderWorkflowResults({ label, rows, paused }) + '\n');
    console.log(`label ${label}: ${rows.length} run(s), ${rows.filter((r) => r.pending.length).length} not fully scored, ${paused.length} paused; wrote ${SCORES_FILE(label)} and ${RESULTS_MD(label)}`);
  } else {
    console.error(usage);
    process.exit(2);
  }
}
