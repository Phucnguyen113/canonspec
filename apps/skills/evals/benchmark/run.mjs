#!/usr/bin/env node
// The canonspec-kit benchmark (spec §8.1): arms fork / A / AB × models × every suite, one command per
// batch. See README.md in this directory.
//
//   node canonspec/evals/benchmark/run.mjs plan --models haiku,sonnet,opus [--n 5] [--arms fork,A,AB] [--suites …] [--only 1,L1]
//   node canonspec/evals/benchmark/run.mjs run --models haiku --suites qa [--arms A,AB,noqa]   (the qa suite, apart)
//   node canonspec/evals/benchmark/run.mjs run --models haiku [--n 5] [--arms fork,A,AB] [--suites core,…] [--jobs 4] [--only 1,L1] [--label main]
//   node canonspec/evals/benchmark/run.mjs run --models haiku --superpowers-tag latest     (C2, report only)
//   node canonspec/evals/benchmark/run.mjs judge [--suites …] [--jobs 4] [--label main]
//   node canonspec/evals/benchmark/run.mjs rows [--suites …] [--label main]
//   node canonspec/evals/benchmark/run.mjs report [--suites …] [--only …] [--label main]
//   node canonspec/evals/benchmark/run.mjs import-arm --from main --to cp3 --arms fork [--suites …]
//   node canonspec/evals/benchmark/run.mjs rescore --only C1 [--label main]
//
// --label names a batch series (default "main"): its own results, verdicts, runs/ and RESULTS file, so
// a smoke batch (--label cp1-smoke) never mixes with the real one. --only takes scenario tags (the
// name before the first "-": 1, 7b, L1, T1b, S1, R1, F1) for every suite, the plan and the report.
//
// plan, rows, report, import-arm and rescore make no model call. run and judge do: ask the user first.
// Suites: core (evals/scenarios without the QA ones, plus benchmark/scenarios L1–L3 and C1, run here) and
// the four experiments (run by their own harness with --plugin-arms; their rows come from `rows --benchmark`)
// make the fork-vs-add-on decision. The qa suite (evals/scenarios 28–29f, run here) is apart: add-on
// arms only, plus the noqa control on 29 and 29b; it runs only with --suites qa and is reported in its
// own RESULTS-qa file.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { rejudge, runScenario } from '../run.mjs';
import { applyPassRule } from '../lib/pass.mjs';
import { askJudge, judgePrompt, judgeTranscript, readTurns, runPluginDirs, toolsPerTurn } from '../lib/judge.mjs';
import { archiveRun, benchmarkFields, benchmarkFile, BENCHMARK_RUNS, checkLabel, DEFAULT_LABEL, infraGuard, readJsonl, rowFields } from '../lib/runs.mjs';
import { ARM_NAMES, QA_CONTROL_ARM, SUPERPOWERS_REPO, SUPERPOWERS_TAG, buildArms, writeArmsFile } from './arms.mjs';
import { analyze, renderResults, DEFAULTS, tagOf } from './analyze.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const evalsDir = join(here, '..');
const expDir = join(evalsDir, 'experiments');
// The core suite's files for a label (lib/runs.mjs benchmarkFile): results.jsonl, verdicts.jsonl and
// RESULTS.md for the default label, results-<label>.jsonl … for any other.
const RESULTS = (label = DEFAULT_LABEL) => benchmarkFile(here, 'results', label);
const VERDICTS = (label = DEFAULT_LABEL) => benchmarkFile(here, 'verdicts', label);
const RESULTS_MD = (label = DEFAULT_LABEL) => join(here, label === DEFAULT_LABEL ? 'RESULTS.md' : `RESULTS-${checkLabel(label)}.md`);
const QA_RESULTS_MD = (label = DEFAULT_LABEL) => join(here, label === DEFAULT_LABEL ? 'RESULTS-qa.md' : `RESULTS-qa-${checkLabel(label)}.md`);
const run = promisify(execFile);

// C2: these core scenarios again, add-on arms only, with the latest superpowers. Report only.
export const C2_SCENARIOS = ['L1-long-plan', '1-grounding-before-questions', '3-approved-drift', '4-draft-drift-option-1', '8-ui-decision'];

const lines = (f) => readJsonl(f);
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const jsonNames = (dir) => readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json'));
const byNumber = (a, b) => a.localeCompare(b, 'en', { numeric: true });

// ---- suites ----------------------------------------------------------------------------------------

// The QA scenarios (qa-checklist, qa-run): <n>[letter]-qa-…
const QA_RE = /^\d+[a-z]?-qa-/;
// Scenarios that load the `canonspec` plugin alone (`corePluginOnly`): the arms compare whole kits, so they stay out of the suites.
const CORE_ONLY_RE = /-core-only$/;
// The agent-first trigger scenarios (40–51, `"arm": "S"`) run on the standalone arm: not part of these suites.
const TRIGGER_RE = /-trigger-/;
const scenarioList = (dirs, keep) => dirs.flatMap((dir) => jsonNames(dir).filter(keep).sort(byNumber).map((name) => {
  const file = join(dir, `${name}.json`);
  return { name, file, judged: Boolean(readJson(file).judge) };
}));
export function coreScenarios() {
  return scenarioList([join(evalsDir, 'scenarios'), join(here, 'scenarios')], (name) => !QA_RE.test(name) && !CORE_ONLY_RE.test(name) && !TRIGGER_RE.test(name));
}
export function qaScenarios() {
  return scenarioList([join(evalsDir, 'scenarios')], (name) => QA_RE.test(name));
}

// The qa suite: the add-on arms on every QA scenario, and the control arm (A without the qa skills)
// on the scenarios that make sense without them.
export const QA_ARMS = ['A', 'AB', QA_CONTROL_ARM];
export const QA_CONTROL_SCENARIOS = ['29-qa-run-no-browser', '29b-qa-run-blocked-given'];
// --arms (null when not given) → the qa arms it names; none given → all of them.
export const qaArmsOf = (arms) => (arms ? QA_ARMS.filter((a) => arms.includes(a)) : QA_ARMS);
export const qaArmsFor = (name, arms) => arms.filter((a) => a !== QA_CONTROL_ARM || QA_CONTROL_SCENARIOS.includes(name));
const decisionArmsOf = (arms) => (arms ?? ARM_NAMES).filter((a) => ARM_NAMES.includes(a));

const scenarioCache = new Map();
function coreScenarioOf(name) {
  if (!scenarioCache.has(name)) {
    const found = [...coreScenarios(), ...qaScenarios()].find((s) => s.name === name);
    if (!found) throw new Error(`unknown core or qa scenario ${name}`);
    scenarioCache.set(name, readJson(found.file));
  }
  return scenarioCache.get(name);
}

const expScenarios = (suite, judged) => () => jsonNames(join(expDir, suite, 'scenarios')).sort(byNumber).map((name) => ({ name, judged: judged(readJson(join(expDir, suite, 'scenarios', `${name}.json`))) }));
// What every harness gets from a batch: the batch shape, its label, and --only (whole tags; a tag no
// scenario of that harness has selects nothing there).
const common = (o) => ['--models', o.models.join(','), '--arms', o.arms.join(','), '--n', String(o.n), '--jobs', String(o.jobs), '--label', o.label ?? DEFAULT_LABEL, ...(o.only?.length ? ['--only', o.only.join(',')] : [])];
const onlyTags = (only) => (s) => !only?.length || only.includes(tagOf(s.name ?? s));

// judged: whether a run's pass needs a verdict from the blind judge (for the plan and `judge`).
export const SUITES = {
  core: { scenarios: coreScenarios },
  'design-context': {
    scenarios: expScenarios('design-context', () => true), // its questions live in judge.mjs
    run: (o) => ['run-ab.mjs', '--plugin-arms', o.armsFile, ...common(o)],
    judge: (o) => ['judge.mjs', '--benchmark', '--jobs', String(o.jobs), '--label', o.label ?? DEFAULT_LABEL],
    rows: (label = DEFAULT_LABEL) => ['run-ab.mjs', 'rows', '--benchmark', '--label', label],
  },
  'design-iteration': {
    scenarios: expScenarios('design-iteration', (s) => Boolean(s.judge)),
    run: (o) => ['ab.mjs', 'run', '--plugin-arms', o.armsFile, ...common(o)],
    judge: (o) => ['ab.mjs', 'judge', '--benchmark', '--jobs', String(o.jobs), '--label', o.label ?? DEFAULT_LABEL],
    rows: (label = DEFAULT_LABEL) => ['ab.mjs', 'rows', '--benchmark', '--label', label],
  },
  'anchor-review': {
    scenarios: expScenarios('anchor-review', () => false), // its benchmark pass needs no judge
    run: (o) => ['ab.mjs', 'run', '--plugin-arms', o.armsFile, ...common(o)],
    judge: null,
    rows: (label = DEFAULT_LABEL) => ['ab.mjs', 'rows', '--benchmark', '--label', label],
  },
  'trial-fixes': {
    scenarios: expScenarios('trial-fixes', (s) => Boolean(s.judge)),
    run: (o) => ['ab.mjs', 'run', '--plugin-arms', o.armsFile, ...common(o)],
    judge: (o) => ['ab.mjs', 'judge', '--benchmark', '--jobs', String(o.jobs), '--label', o.label ?? DEFAULT_LABEL],
    rows: (label = DEFAULT_LABEL) => ['ab.mjs', 'rows', '--benchmark', '--label', label],
  },
  // Not part of the decision: run here like core, only with --suites qa.
  qa: { scenarios: qaScenarios },
};
// The suites the fork-vs-add-on decision is made on (the default of every command).
export const DECISION_SUITES = Object.keys(SUITES).filter((s) => s !== 'qa');
const isExperiment = (s) => s !== 'core' && s !== 'qa';

// ---- plan ------------------------------------------------------------------------------------------

// Mean costUsd per model over earlier runs, the most expensive single run, and the mean judge cost.
export function costHistory(resultFiles, verdictFiles) {
  const perModel = {};
  let maxRun = null;
  for (const r of resultFiles.flatMap(lines)) {
    if (typeof r.model !== 'string' || typeof r.costUsd !== 'number' || !(r.costUsd > 0)) continue;
    const m = (perModel[r.model] ??= { sum: 0, n: 0 });
    m.sum += r.costUsd;
    m.n += 1;
    maxRun = Math.max(maxRun ?? 0, r.costUsd);
  }
  const judge = verdictFiles.flatMap(lines).map((v) => v.costUsd ?? v.judgeCostUsd).filter((c) => typeof c === 'number' && c > 0);
  return {
    perModel: Object.fromEntries(Object.entries(perModel).map(([k, { sum, n }]) => [k, { mean: sum / n, n }])),
    maxRun,
    judgeMean: judge.length ? judge.reduce((a, b) => a + b, 0) / judge.length : null,
    judgeN: judge.length,
  };
}

function historyFiles() {
  const all = readdirSync(evalsDir, { recursive: true }).map(String);
  return {
    results: all.filter((f) => /(^|\/)results[^/]*\.jsonl$/.test(f)).map((f) => join(evalsDir, f)),
    verdicts: all.filter((f) => /(^|\/)verdicts[^/]*\.jsonl$/.test(f)).map((f) => join(evalsDir, f)),
  };
}

// Run counts per suite and an estimate from history: no model call, no network. only: scenario tags.
// arms: --arms, or null when not given (the decision suites then take fork, A, AB; the qa suite every
// qa arm). The qa suite is counted apart (p.qa), never in the decision total.
export function planBenchmark({ models, n = 5, arms: armsArg = null, suites = DECISION_SUITES, c2 = true, only = null }, history) {
  const arms = decisionArmsOf(armsArg);
  const costOf = (m) => {
    const h = history.perModel[m];
    return h ? { costPerRun: h.mean, estimated: false, historyRuns: h.n } : { costPerRun: history.maxRun, estimated: true, historyRuns: 0 };
  };
  const perModel = Object.fromEntries(models.map((m) => [m, { ...costOf(m), runs: 0, costUsd: 0, c2Runs: 0, c2CostUsd: 0, qaRuns: 0, qaCostUsd: 0 }]));
  const money = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : x);
  const judgeCost = (k) => money(history.judgeMean === null ? null : k * history.judgeMean);
  const out = [];
  for (const suite of suites.filter((s) => s !== 'qa')) {
    const scs = SUITES[suite].scenarios().filter(onlyTags(only));
    const perModelRuns = scs.length * arms.length * n;
    let costUsd = 0;
    for (const m of models) {
      perModel[m].runs += perModelRuns;
      const c = perModel[m].costPerRun === null ? null : perModelRuns * perModel[m].costPerRun;
      perModel[m].costUsd = perModel[m].costUsd === null || c === null ? null : perModel[m].costUsd + c;
      costUsd = costUsd === null || c === null ? null : costUsd + c;
    }
    const judged = scs.filter((s) => s.judged).length * arms.length * n * models.length;
    out.push({ suite, scenarios: scs.length, runs: perModelRuns * models.length, judged, costUsd: money(costUsd), judgeCostUsd: judgeCost(judged) });
  }
  const sum = (k) => out.reduce((s, x) => (s === null || x[k] === null ? null : s + x[k]), 0);
  const total = { scenarios: sum('scenarios'), runs: sum('runs'), judged: sum('judged'), costUsd: sum('costUsd'), judgeCostUsd: sum('judgeCostUsd') };
  let c2Out = null;
  const addon = arms.filter((a) => a !== 'fork');
  if (c2 && suites.includes('core') && addon.length) {
    const core = coreScenarios();
    const scs = C2_SCENARIOS.map((name) => core.find((s) => s.name === name)).filter(onlyTags(only));
    const perModelRuns = scs.length * addon.length * n;
    let costUsd = 0;
    for (const m of models) {
      perModel[m].c2Runs = perModelRuns;
      const c = perModel[m].costPerRun === null ? null : perModelRuns * perModel[m].costPerRun;
      perModel[m].c2CostUsd = c;
      costUsd = costUsd === null || c === null ? null : costUsd + c;
    }
    const judged = scs.filter((s) => s.judged).length * addon.length * n * models.length;
    c2Out = { scenarios: scs.length, arms: addon, runs: perModelRuns * models.length, judged, costUsd: money(costUsd), judgeCostUsd: judgeCost(judged) };
  }
  let qaOut = null;
  const qaArms = qaArmsOf(armsArg);
  if (suites.includes('qa') && qaArms.length) {
    const scs = qaScenarios().filter(onlyTags(only));
    const perModelRuns = scs.reduce((k, s) => k + qaArmsFor(s.name, qaArms).length * n, 0);
    let costUsd = 0;
    for (const m of models) {
      perModel[m].qaRuns = perModelRuns;
      const c = perModel[m].costPerRun === null ? null : perModelRuns * perModel[m].costPerRun;
      perModel[m].qaCostUsd = c;
      costUsd = costUsd === null || c === null ? null : costUsd + c;
    }
    const judged = scs.filter((s) => s.judged).reduce((k, s) => k + qaArmsFor(s.name, qaArms).length * n, 0) * models.length;
    qaOut = { scenarios: scs.length, arms: qaArms, runs: perModelRuns * models.length, judged, costUsd: money(costUsd), judgeCostUsd: judgeCost(judged) };
  }
  return { models, n, arms, only, suites: out, total, c2: c2Out, qa: qaOut, perModel, history };
}

const qaLabel = (arms) => {
  const addon = arms.filter((a) => a !== QA_CONTROL_ARM);
  const control = arms.includes(QA_CONTROL_ARM) ? `${QA_CONTROL_ARM} on ${QA_CONTROL_SCENARIOS.map(tagOf).join(', ')}` : '';
  return `qa (${[addon.join(', '), control].filter(Boolean).join('; ')})`;
};

const usd = (x) => (x === null || x === undefined ? 'unknown' : `$${x.toFixed(2)}`);
const usd3 = (x) => (x === null || x === undefined ? 'unknown' : `$${x.toFixed(3)}`);

export function formatPlan(p) {
  const pad = (s, w) => String(s).padEnd(w);
  const lpad = (s, w) => String(s).padStart(w);
  const row = (name, sc, runs, judged, cost, jcost) => `${pad(name, 20)}${lpad(sc, 10)}${lpad(runs, 8)}${lpad(judged, 8)}${lpad(cost, 14)}${lpad(jcost, 14)}`;
  const out = [];
  const armsText = p.suites.length ? `${p.arms.length} arm(s) (${p.arms.join(', ')})` : 'the qa suite\'s arms';
  out.push(`Benchmark plan: ${p.models.length} model(s) (${p.models.join(', ')}) × ${armsText} × n=${p.n} per cell${p.only?.length ? `, only ${p.only.join(',')}` : ''}. No model call was made.`, '');
  out.push(row('suite', 'scenarios', 'runs', 'judged', 'est. runs', 'est. judge'));
  for (const s of p.suites) out.push(row(s.suite, s.scenarios, s.runs, s.judged, usd(s.costUsd), usd(s.judgeCostUsd)));
  if (p.suites.length) out.push(row('total (decision)', p.total.scenarios, p.total.runs, p.total.judged, usd(p.total.costUsd), usd(p.total.judgeCostUsd)));
  if (p.c2) out.push(row(`C2 (${p.c2.arms.join(', ')} only)`, p.c2.scenarios, p.c2.runs, p.c2.judged, usd(p.c2.costUsd), usd(p.c2.judgeCostUsd)));
  if (p.qa) out.push(row(qaLabel(p.qa.arms), p.qa.scenarios, p.qa.runs, p.qa.judged, usd(p.qa.costUsd), usd(p.qa.judgeCostUsd)));
  const extra = [p.c2, p.qa].filter(Boolean);
  if (extra.length) {
    const parts = [p.total, ...extra];
    const add = (k) => (parts.some((x) => x[k] === null) ? null : parts.reduce((a, x) => a + x[k], 0));
    out.push(row('all', '', add('runs'), add('judged'), usd(add('costUsd')), usd(add('judgeCostUsd'))));
  }
  out.push('', 'Cost per run (mean costUsd of earlier runs in evals/**/results*.jsonl):');
  for (const m of p.models) {
    const x = p.perModel[m];
    out.push(x.estimated
      ? `  ${pad(m, 7)} ${usd3(x.costPerRun)}: no history for this model; using the max known per-run cost as a conservative estimate`
      : `  ${pad(m, 7)} ${usd3(x.costPerRun)} from ${x.historyRuns} run(s)`);
  }
  out.push(p.history.judgeMean === null ? 'Judge (sonnet): no cost history.' : `Judge (sonnet): ${usd3(p.history.judgeMean)} per verdict from ${p.history.judgeN} verdict(s).`);
  out.push('', 'Batches by model (one `run --models <m>` each, then `run --models <m> --superpowers-tag latest` for C2):');
  for (const m of p.models) {
    const x = p.perModel[m];
    const c = x.costUsd === null || x.c2CostUsd === null || x.qaCostUsd === null ? null : x.costUsd + (x.c2CostUsd ?? 0) + (x.qaCostUsd ?? 0);
    out.push(`  ${pad(m, 7)} ${x.runs} run(s)${p.c2 ? ` + ${x.c2Runs} C2` : ''}${p.qa ? ` + ${x.qaRuns} qa` : ''} ≈ ${usd(c)} before judging`);
  }
  out.push('', 'Dollar figures are the API-equivalent cost the CLI reports; on a subscription they count against its limits.');
  return out.join('\n');
}

// ---- C2: the superpowers tag -----------------------------------------------------------------------

// "latest" → the highest release tag (vX.Y.Z, no pre-release) of the repo; any other tag as given.
export async function resolveSuperpowersTag(tag, repo = SUPERPOWERS_REPO) {
  if (tag !== 'latest') return tag;
  const { stdout } = await run('git', ['ls-remote', '--tags', '--refs', repo]);
  const tags = stdout.split('\n').map((l) => l.split('\trefs/tags/')[1]).filter((t) => t && /^v?\d+\.\d+\.\d+$/.test(t));
  if (!tags.length) throw new Error(`no release tag in ${repo}`);
  const v = (t) => t.replace(/^v/, '').split('.').map(Number);
  tags.sort((a, b) => { const [x, y] = [v(a), v(b)]; return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; });
  return tags[0];
}

// What a batch with --superpowers-tag <requested> (resolved to <resolved>) is: the tested arms
// ("tested"), C2 ("c2"), or nothing at all ("identical": latest is the tested tag, so C2 would only
// repeat the tested runs under another name).
export function superpowersMode(requested, resolved) {
  if (resolved !== SUPERPOWERS_TAG) return 'c2';
  return requested === 'latest' ? 'identical' : 'tested';
}

// ---- core suite rows -------------------------------------------------------------------------------

// Which judge questions a verdict answers: a short hash of the scenario's `judge` object. `judge`
// stamps every new verdict with it; `rescore` stamps the rows it re-scored, and such a row takes only
// a verdict on the same questions, so a verdict on older questions is not counted and `judge` asks
// again. A row without the stamp (recorded before rescore existed) takes any verdict of its key.
export const questionsHash = (questions) => (questions ? createHash('sha256').update(JSON.stringify(questions)).digest('hex').slice(0, 12) : null);
export function verdictIndex(verdicts) {
  const m = new Map();
  for (const v of verdicts) { if (!m.has(v.key)) m.set(v.key, []); m.get(v.key).push(v); }
  return m;
}
// The verdict that counts for a row: the last usable one, else the last error (pending), else none.
export function verdictOf(row, index) {
  const all = index.get(row.key) ?? [];
  const usable = row.judgeQuestions ? all.filter((v) => v.judgeQuestions === row.judgeQuestions) : all;
  return usable.findLast((v) => !v.error) ?? usable.at(-1);
}

// Pass = every check of the run passed (run.mjs, isolation included) and the scenario's pass rules hold
// (lib/pass.mjs). A judged scenario without a usable verdict is pending. C2 rows (sc "C2:<name>") use
// <name>'s scenario.
// suite: 'core', or 'qa' for the qa suite's rows (the same pass rules).
export function coreRows(results, verdicts, scenarioOf = coreScenarioOf, suite = 'core') {
  const vs = verdictIndex(verdicts);
  return results.map((r) => {
    const scenario = scenarioOf(r.sc.replace(/^C2:/, ''));
    const rule = applyPassRule(scenario.pass, { verdict: verdictOf(r, vs), changedFiles: r.changedFiles ?? [], turnsRun: r.turnsRun ?? 0, toolsInTurn: (t) => r.turnTools?.[t - 1] ?? [] });
    const pending = Boolean(scenario.judge) && rule.pending;
    const row = { suite, sc: r.sc, model: r.model, arm: r.arm, rep: r.rep, pass: Boolean(r.checksPass) && rule.pass, pending, isolated: r.isolated, costUsd: r.costUsd ?? 0, ...rowFields(r) };
    if (r.superpowersTag) row.superpowersTag = r.superpowersTag;
    return row;
  });
}

// ---- run -------------------------------------------------------------------------------------------

// runOne, resultsFile and runsRoot are for tests (a fake runner, temp files); returns false when the
// batch stopped on infrastructure failures (setup failures included: run.mjs runInfra). scName: the
// row's scenario name (C2 prefixes "C2:"); label: the batch series (lib/runs.mjs). suite: 'core' or
// 'qa' (the rows' suite and their archive folder); armsOf: the arms a scenario runs on.
export async function runCore({ models, arms, n, jobs, kits, scenarios, scName = (name) => name, label = DEFAULT_LABEL, superpowersTag, runOne = runScenario, resultsFile = RESULTS(label), runsRoot = join(BENCHMARK_RUNS, label), suite = 'core', armsOf = () => arms }) {
  const done = new Set(lines(resultsFile).map((r) => r.key));
  const queue = [];
  // Interleaved by rep so a stopped batch still leaves a balanced sample.
  for (let rep = 1; rep <= n; rep++) for (const s of scenarios) for (const arm of armsOf(s)) for (const model of models) {
    const sc = scName(s.name);
    const key = `${model}|${arm}|${sc}|${rep}`;
    if (!done.has(key)) queue.push({ key, model, arm, sc, rep, name: s.name, file: s.file });
  }
  console.log(`${suite}: ${queue.length} run(s), ${jobs} at a time`);
  const guard = infraGuard();
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < queue.length && !guard.stopped) {
      const { name, file, ...r } = queue[i++];
      const t0 = Date.now();
      try {
        const s = await runOne(name, { model: r.model, kit: kits[r.arm], scenarioFile: file });
        // An infrastructure failure (limit, API error, CLI not starting) is not recorded, so the
        // key stays out of the done set and a resumed batch runs it again.
        if (s.infra) { console.log(`infra ${r.key}: ${s.infra} (not recorded)`); guard.record(s.infra); continue; }
        guard.record(null);
        const dir = archiveRun(s.dir, suite, r.key, { changedFiles: s.changedFiles, root: runsRoot });
        const row = {
          ...r, suite, dir, tmpDir: s.dir, costUsd: s.costUsd, turnsRun: s.turnsRun, checksPass: s.pass,
          failedChecks: s.results.filter((x) => !x.pass).map((x) => x.type), isolated: s.results.find((x) => x.type === 'isolated')?.pass,
          changedFiles: s.changedFiles, turnTools: toolsPerTurn(readTurns(s.dir)), superpowersTag, ...benchmarkFields(kits[r.arm], label, s), secs: Math.round((Date.now() - t0) / 1000),
        };
        appendFileSync(resultsFile, JSON.stringify(row) + '\n');
        console.log(`done ${r.key} $${s.costUsd.toFixed(2)} ${row.secs}s ${s.pass ? 'checks ok' : `failed: ${row.failedChecks.join(', ')}`}`);
      } catch (e) { console.log(`error ${r.key}: ${e.message} (not recorded)`); guard.record(`runner error: ${e.message}`); }
    }
  }));
  return !guard.stopped;
}

// Returns false when the harness stopped on infrastructure failures (exit 3): the batch stops too.
function spawnSuite(suite, args) {
  console.log(`\n== ${suite}: node ${args.join(' ')}`);
  const r = spawnSync(process.execPath, args, { cwd: join(expDir, suite), stdio: 'inherit' });
  if (r.status !== 0) console.log(`${suite} exited with ${r.status ?? r.signal}`);
  return r.status !== 3;
}

async function runBatch(o) {
  const tag = await resolveSuperpowersTag(o.superpowersTag);
  const mode = superpowersMode(o.superpowersTag, tag);
  if (mode === 'identical') {
    console.log(`C2 is identical to the tested tag: the latest superpowers release is ${tag}, the tag the arms are tested with (kit.config.json superpowers.testedTag). Nothing to run.`);
    return;
  }
  const c2 = mode === 'c2';
  let { suites } = o;
  let arms = decisionArmsOf(o.arms);
  let qaArms = suites.includes('qa') ? qaArmsOf(o.arms) : [];
  if (c2) {
    // C2 is the add-on with the newest superpowers on L1 and 1, 3, 4, 8: report only, never the fork.
    arms = arms.filter((a) => a !== 'fork');
    if (suites.some((s) => s !== 'core')) console.log(`C2 (superpowers ${tag}) runs the core scenarios ${C2_SCENARIOS.join(', ')} only; other suites skipped`);
    suites = ['core'];
    qaArms = [];
  }
  const decision = suites.some((s) => s !== 'qa');
  const toBuild = [...new Set([...(decision ? arms : []), ...qaArms])];
  const armsRoot = join(o.armsDir, tag);
  console.log(`building arm(s) ${toBuild.join(', ')} with superpowers ${tag} in ${armsRoot}`);
  const kits = await buildArms(armsRoot, { arms: toBuild, superpowersTag: tag });
  const armsFile = join(armsRoot, 'arms.json');
  writeArmsFile(kits, armsFile);
  console.log(`label ${o.label}; arm hashes ${Object.entries(kits).map(([a, k]) => `${a}=${k.armHash}`).join(', ')}; kit ${Object.values(kits)[0]?.kitCommit}`);
  if (suites.includes('core')) {
    const all = coreScenarios();
    const scenarios = (c2 ? C2_SCENARIOS.map((name) => all.find((s) => s.name === name)) : all).filter(onlyTags(o.only));
    const ok = await runCore({ ...o, arms, kits, scenarios, scName: c2 ? (name) => `C2:${name}` : (name) => name, superpowersTag: tag });
    if (!ok) { process.exitCode = 3; return; }
  }
  if (qaArms.length) {
    const scenarios = qaScenarios().filter(onlyTags(o.only));
    const ok = await runCore({ ...o, suite: 'qa', arms: qaArms, armsOf: (s) => qaArmsFor(s.name, qaArms), kits, scenarios, superpowersTag: tag, resultsFile: suiteFiles('qa', o.label).results, runsRoot: join(BENCHMARK_RUNS, o.label ?? DEFAULT_LABEL) });
    if (!ok) { process.exitCode = 3; return; }
  }
  for (const suite of suites.filter(isExperiment)) {
    if (!spawnSuite(suite, SUITES[suite].run({ ...o, arms, armsFile }))) { console.log('stopping the batch: infrastructure failures'); process.exitCode = 3; return; }
  }
}

// ---- judge -----------------------------------------------------------------------------------------

// The core runs that need a verdict: a judged scenario (those --only keeps) and no usable verdict that
// counts for the row (verdictOf: a re-scored row needs one on its current questions).
export function coreJudgeTodo(results, verdicts, { only = null, scenarioOf = coreScenarioOf } = {}) {
  const vs = verdictIndex(verdicts);
  return results.filter((r) => {
    const name = r.sc.replace(/^C2:/, '');
    if (!onlyTags(only)(name) || !scenarioOf(name).judge) return false;
    const v = verdictOf(r, vs);
    return !v || Boolean(v.error);
  });
}

async function judgeCore(jobs, label, only = null, suite = 'core') {
  const files = suiteFiles(suite, label);
  const todo = coreJudgeTodo(lines(files.results), lines(files.verdicts), { only });
  console.log(`${suite}: ${todo.length} run(s) to judge`);
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < todo.length) {
      const r = todo[i++];
      if (!existsSync(r.dir)) { console.log(`skip ${r.key}: run dir ${r.dir} is gone (benchmark/runs/ was cleared?)`); continue; }
      const scenario = coreScenarioOf(r.sc.replace(/^C2:/, ''));
      const transcript = judgeTranscript(readTurns(r.dir), { userTurns: scenario.turns, roots: runPluginDirs(r.dir) });
      const v = await askJudge(judgePrompt({ transcript, questions: scenario.judge }));
      appendFileSync(files.verdicts, JSON.stringify({ key: r.key, judgeQuestions: questionsHash(scenario.judge), ...v }) + '\n');
      console.log(r.key, JSON.stringify(v).slice(0, 200));
    }
  }));
}

// ---- rows and report -------------------------------------------------------------------------------

export function collectRows(suites = DECISION_SUITES, label = DEFAULT_LABEL) {
  const rows = [];
  if (suites.includes('core')) rows.push(...coreRows(lines(RESULTS(label)), lines(VERDICTS(label))));
  if (suites.includes('qa')) {
    const f = suiteFiles('qa', label);
    rows.push(...coreRows(lines(f.results), lines(f.verdicts), coreScenarioOf, 'qa'));
  }
  for (const suite of suites.filter(isExperiment)) {
    const out = execFileSync(process.execPath, SUITES[suite].rows(label), { cwd: join(expDir, suite), encoding: 'utf8', maxBuffer: 1 << 28 });
    rows.push(...out.split('\n').filter(Boolean).map((l) => JSON.parse(l)));
  }
  return rows;
}

// What a full benchmark has, for the completeness check: every scenario of these suites (those --only
// keeps) × models × arms × n.
// The qa suite is not part of the decision, so it has no expected cells.
export function expectedCells({ suites, models, arms, n, only = null }) {
  return { models, arms, n, scenarios: suites.filter((s) => s !== 'qa').flatMap((s) => SUITES[s].scenarios().filter(onlyTags(only)).map((x) => x.name)) };
}

// The qa suite's report: pass counts per scenario, model and arm. No decision, no statistics.
export function renderQaResults(rows, label = DEFAULT_LABEL) {
  const usable = rows.filter((r) => !r.pending && r.isolated !== false);
  const left = rows.length - usable.length;
  const scenarios = [...new Set(rows.map((r) => r.sc))].sort(byNumber);
  const models = [...new Set(rows.map((r) => r.model))];
  const cell = (sc, m, arm) => {
    const rs = usable.filter((r) => r.sc === sc && r.model === m && r.arm === arm);
    return rs.length ? `${rs.filter((r) => r.pass).length}/${rs.length}` : '–';
  };
  const out = [
    `# QA skills benchmark (label ${label})`,
    '',
    `Not part of the fork-vs-add-on decision. Arms: A and AB (the add-on), ${QA_CONTROL_ARM} (A without qa-checklist and qa-run; ${QA_CONTROL_SCENARIOS.join(', ')} only). A cell is passing / usable runs.`,
    '',
    `| scenario | model | ${QA_ARMS.join(' | ')} |`,
    `|---|---|${QA_ARMS.map(() => '---').join('|')}|`,
    ...scenarios.flatMap((sc) => models.map((m) => `| ${sc} | ${m} | ${QA_ARMS.map((a) => cell(sc, m, a)).join(' | ')} |`)),
  ];
  if (left) out.push('', `Left out: ${left} run(s), not judged yet or not isolated.`);
  return out.join('\n');
}

// One label at a time. An arm whose rows carry more than one arm hash ran different code: refused,
// nothing written (re-run the arm under a new label, or drop the stale rows).
function report(suites, expected, label) {
  if (suites.includes('qa')) {
    const rows = collectRows(['qa'], label);
    writeFileSync(QA_RESULTS_MD(label), renderQaResults(rows, label) + '\n');
    console.log(`label ${label}: ${rows.length} qa row(s); wrote ${QA_RESULTS_MD(label)}`);
  }
  const decisionSuites = suites.filter((s) => s !== 'qa');
  if (!decisionSuites.length) return;
  const rows = collectRows(decisionSuites, label);
  const a = analyze(rows, { ...DEFAULTS, expected });
  if (a.armHashConflicts.length) {
    console.error(`refused: label ${label} mixes arm builds:`);
    for (const c of a.armHashConflicts) console.error(`  - ${c.arm}${c.c2 ? ' (C2)' : ''}: ${c.hashes.map((h) => `${h} (${c.counts[h]} row(s))`).join(', ')}`);
    console.error('Run the rebuilt arm under a new --label, or remove the stale rows, then report again.');
    process.exitCode = 1;
    return;
  }
  writeFileSync(RESULTS_MD(label), renderResults(a, rows) + '\n');
  console.log(`label ${label}: ${rows.length} row(s), ${a.excluded.length} left out, ${a.completeness.missing.length} cell(s) short of n=${a.completeness.n}; proposed winner: ${a.decision.winner}; with Holm: ${a.decisionHolm?.winner ?? '–'}`);
  for (const r of a.decision.reasons) console.log(`  - ${r}`);
  console.log(`wrote ${RESULTS_MD(label)}`);
}

// ---- import-arm ------------------------------------------------------------------------------------

// The results and verdicts files of one suite for a label: core's beside this script, each
// experiment's results-benchmark / verdicts-benchmark in its own directory.
export function suiteFiles(suite, label, { coreDir = here, expRoot = expDir } = {}) {
  if (suite === 'core') return { results: benchmarkFile(coreDir, 'results', label), verdicts: benchmarkFile(coreDir, 'verdicts', label) };
  if (suite === 'qa') return { results: benchmarkFile(coreDir, 'results-qa', label), verdicts: benchmarkFile(coreDir, 'verdicts-qa', label) };
  const dir = join(expRoot, suite);
  return { results: benchmarkFile(dir, 'results-benchmark', label), verdicts: benchmarkFile(dir, 'verdicts-benchmark', label) };
}

// Re-measure the arms that changed under a new label and reuse an unchanged arm: copies that arm's
// result rows and their verdicts from label `from` to label `to` in every suite, with `label` rewritten
// and everything else kept (dir still points at the archived runs of `from`; kitCommit and armHash
// stay as built). Only when the arm is the same build everywhere: its rows in `from` carry one
// armHash, that hash equals currentHashes[arm] (the arm as buildArms builds it now), and any rows of
// the arm already in `to` carry it too. Otherwise nothing is written. C2 rows are left out (another
// superpowers). A key `to` already has is skipped, so a second import adds nothing.
// Returns { errors, copied: { [suite]: { results, verdicts } } | null }.
export function importArm({ from, to, arms, suites = Object.keys(SUITES), currentHashes = {}, files = suiteFiles }) {
  const errors = [];
  if (from === to) errors.push('--from and --to are the same label');
  const isC2 = (r) => String(r.sc).startsWith('C2:');
  const data = suites.map((suite) => {
    const src = files(suite, from);
    const dst = files(suite, to);
    return { suite, dst, results: lines(src.results), verdicts: lines(src.verdicts), targetResults: lines(dst.results), targetVerdicts: lines(dst.verdicts) };
  });
  for (const arm of arms) {
    const hashes = [...new Set(data.flatMap((d) => d.results.filter((r) => r.arm === arm && !isC2(r)).map((r) => r.armHash ?? null)))];
    const current = currentHashes[arm];
    if (!hashes.length) { errors.push(`${arm}: label ${from} has no rows of this arm`); continue; }
    if (hashes.length > 1) { errors.push(`${arm}: label ${from} mixes builds ${hashes.join(', ')}`); continue; }
    if (!current) { errors.push(`${arm}: no current arm hash to compare with`); continue; }
    if (hashes[0] !== current) { errors.push(`${arm}: current build ${current}, label ${from} has ${hashes[0]}: the arm changed, re-run it instead`); continue; }
    const other = [...new Set(data.flatMap((d) => d.targetResults.filter((r) => r.arm === arm && !isC2(r) && r.armHash !== current).map((r) => r.armHash ?? null)))];
    if (other.length) errors.push(`${arm}: label ${to} already has ${other.join(', ')}, not ${current}`);
  }
  if (errors.length) return { errors, copied: null };

  const copied = {};
  for (const d of data) {
    const have = new Set(d.targetResults.map((r) => r.key));
    const rows = d.results.filter((r) => arms.includes(r.arm) && !isC2(r) && !have.has(r.key)).map((r) => ({ ...r, label: to }));
    const keys = new Set(rows.map((r) => r.key));
    const judged = new Set(d.targetVerdicts.map((v) => v.key));
    const verdicts = d.verdicts.filter((v) => keys.has(v.key) && !judged.has(v.key)).map((v) => ('label' in v ? { ...v, label: to } : v));
    if (rows.length) appendFileSync(d.dst.results, rows.map((r) => JSON.stringify(r) + '\n').join(''));
    if (verdicts.length) appendFileSync(d.dst.verdicts, verdicts.map((v) => JSON.stringify(v) + '\n').join(''));
    if (d.results.some((r) => arms.includes(r.arm))) copied[d.suite] = { results: rows.length, verdicts: verdicts.length };
  }
  return { errors, copied };
}

// ---- rescore ---------------------------------------------------------------------------------------

// Re-scores recorded core runs with the scenario files as they are now, from the archived run dirs
// (runs/<label>/core/…; a row imported by import-arm points at another label's): no model call. For a
// scenario whose checks or judge questions changed after its runs (C1, relaxed 2026-11-17). Each row
// of a scenario --only keeps gets checksPass and failedChecks recomputed (the old values are kept under
// `rescored.before`) and is stamped with the scenario's current judge questions (`judgeQuestions`,
// see questionsHash), so `judge` asks the judge again and a verdict on other questions no longer
// counts. `isolated` stays as recorded: the run passed the isolation check when it was recorded, and
// this machine's user-level skills say nothing about that session. The run dir is only read
// (summary.json is not rewritten). A row whose run dir is gone is left as it was and reported.
// rejudgeRun, scenarioFileOf and the paths are for tests.
export function rescoreCore({ label = DEFAULT_LABEL, only, resultsFile = RESULTS(label), runsRoot = join(BENCHMARK_RUNS, label), scenarioFileOf = (name) => coreScenarios().find((s) => s.name === name)?.file, rejudgeRun = rejudge, now = () => new Date().toISOString() }) {
  if (!only?.length) throw new Error('rescore needs --only (the scenario tags whose rows to re-score)');
  const out = { rescored: [], changed: [], missing: [] };
  const rows = lines(resultsFile).map((r) => {
    const name = r.sc.replace(/^C2:/, '');
    if (!onlyTags(only)(name)) return r;
    const file = scenarioFileOf(name);
    if (!file) throw new Error(`unknown core scenario ${name}`);
    const dir = [r.dir, join(runsRoot, 'core', r.key.replace(/[^\w.-]+/g, '_'))].find((d) => d && existsSync(join(d, 'turn-1.jsonl')));
    if (!dir) { out.missing.push(r.key); return r; }
    const s = rejudgeRun(name, dir, { scenarioFile: file, userSkills: [], write: false });
    const results = s.results.filter((x) => x.type !== 'isolated');
    const checksPass = results.every((x) => x.pass) && r.isolated !== false;
    const failedChecks = results.filter((x) => !x.pass).map((x) => x.type);
    const scenario = readJson(file);
    const before = r.rescored?.before ?? { checksPass: r.checksPass, failedChecks: r.failedChecks, judgeQuestions: r.judgeQuestions ?? null };
    const next = { ...r, checksPass, failedChecks, rescored: { at: now(), before } };
    if (scenario.judge) next.judgeQuestions = questionsHash(scenario.judge);
    else delete next.judgeQuestions;
    out.rescored.push(r.key);
    if (checksPass !== Boolean(r.checksPass)) out.changed.push(`${r.key}: checks ${r.checksPass ? 'pass' : 'fail'} → ${checksPass ? 'pass' : `fail (${failedChecks.join(', ')})`}`);
    return next;
  });
  if (out.rescored.length) {
    const tmp = `${resultsFile}.rescore-tmp`;
    writeFileSync(tmp, rows.map((r) => JSON.stringify(r) + '\n').join(''));
    renameSync(tmp, resultsFile);
  }
  return out;
}

// ---- CLI -------------------------------------------------------------------------------------------

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : def; };
  const list = (name, def) => opt(name, def)?.split(',').filter(Boolean);
  const cmd = argv[0];
  const suites = list('--suites', DECISION_SUITES.join(','));
  const unknown = suites.filter((s) => !SUITES[s]);
  // null when not given: the decision suites take fork, A, AB and the qa suite A, AB, noqa.
  const armsArg = list('--arms', null);
  const arms = armsArg ?? ARM_NAMES;
  const known = [...ARM_NAMES, QA_CONTROL_ARM];
  const usage = 'usage: run.mjs plan|run|judge|rows|report|import-arm|rescore [--models a,b] [--n 5] [--arms fork,A,AB,noqa] [--suites core,design-context,design-iteration,anchor-review,trial-fixes,qa] [--jobs 4] [--only 1,L1] [--label main] [--superpowers-tag <tag|latest>] [--arms-dir <dir>] [--from <label> --to <label>]';
  if (unknown.length || arms.some((a) => !known.includes(a))) { console.error(`${usage}\nunknown suite or arm: ${[...unknown, ...arms.filter((a) => !known.includes(a))].join(', ')}`); process.exit(2); }
  let label;
  try { label = checkLabel(opt('--label', DEFAULT_LABEL)); } catch (e) { console.error(`${usage}\n${e.message}`); process.exit(2); }
  const only = list('--only', null);
  if (cmd === 'plan') {
    const models = list('--models', 'haiku,sonnet,opus');
    const files = historyFiles();
    console.log(formatPlan(planBenchmark({ models, n: Number(opt('--n', '5')), arms: armsArg, suites, only }, costHistory(files.results, files.verdicts))));
  } else if (cmd === 'run') {
    const models = list('--models', null);
    if (!models?.length) { console.error(`${usage}\nrun needs --models (one batch per model keeps the spend predictable)`); process.exit(2); }
    await runBatch({ models, arms: armsArg, suites, label, n: Number(opt('--n', '5')), jobs: Number(opt('--jobs', '4')), only, superpowersTag: opt('--superpowers-tag', SUPERPOWERS_TAG), armsDir: opt('--arms-dir', join(tmpdir(), 'canonspec-benchmark')) });
  } else if (cmd === 'judge') {
    const jobs = Number(opt('--jobs', '4'));
    if (suites.includes('core')) await judgeCore(jobs, label, only);
    if (suites.includes('qa')) await judgeCore(jobs, label, only, 'qa');
    for (const suite of suites.filter((s) => isExperiment(s) && SUITES[s].judge)) spawnSuite(suite, SUITES[suite].judge({ jobs, label }));
  } else if (cmd === 'rows') {
    for (const r of collectRows(suites, label)) console.log(JSON.stringify(r));
  } else if (cmd === 'report') {
    report(suites, expectedCells({ suites, models: list('--models', 'haiku,sonnet,opus'), arms: decisionArmsOf(armsArg), n: Number(opt('--n', '5')), only }), label);
  } else if (cmd === 'import-arm') {
    const [from, to] = [opt('--from'), opt('--to')];
    if (!from || !to || !opt('--arms')) { console.error(`${usage}\nimport-arm needs --from, --to and --arms (the unchanged arm(s) to reuse)`); process.exit(2); }
    try { checkLabel(from); checkLabel(to); } catch (e) { console.error(`${usage}\n${e.message}`); process.exit(2); }
    // The arm as it builds now, in a throwaway directory (a batch may be using the shared one).
    const given = opt('--arms-dir');
    const root = given ? join(given, SUPERPOWERS_TAG) : mkdtempSync(join(tmpdir(), 'canonspec-import-arm-'));
    let kits;
    try { kits = await buildArms(root, { arms }); } finally { if (!given) rmSync(root, { recursive: true, force: true }); }
    const currentHashes = Object.fromEntries(Object.entries(kits).map(([a, k]) => [a, k.armHash]));
    const r = importArm({ from, to, arms, suites, currentHashes });
    if (r.errors.length) {
      console.error(`refused, nothing copied:\n${r.errors.map((e) => `  - ${e}`).join('\n')}`);
      process.exitCode = 1;
    } else {
      console.log(`imported ${arms.join(', ')} (${arms.map((a) => `${a}=${currentHashes[a]}`).join(', ')}) from label ${from} to ${to}:`);
      for (const [suite, c] of Object.entries(r.copied)) console.log(`  ${suite}: ${c.results} row(s), ${c.verdicts} verdict(s)`);
    }
  } else if (cmd === 'rescore') {
    if (!only?.length) { console.error(`${usage}\nrescore needs --only (the scenario tags whose core rows to re-score, e.g. C1)`); process.exit(2); }
    const r = rescoreCore({ label, only });
    console.log(`label ${label}: re-scored ${r.rescored.length} core row(s) of ${only.join(',')} from their archived runs; ${r.changed.length} changed their checks result`);
    for (const c of r.changed) console.log(`  - ${c}`);
    if (r.missing.length) console.log(`run dir gone, left as recorded: ${r.missing.join(', ')}`);
    console.log(`next: run.mjs judge --suites core --only ${only.join(',')} --label ${label} (model calls), then report --label ${label}`);
  } else {
    console.error(usage);
    process.exit(2);
  }
}
