#!/usr/bin/env node
// A/B(×2) experiment: does a "working context" paragraph and/or a design-gap rule change how the
// agent treats designs, on a strong and a weak model? Not part of any test suite (costs tokens).
//
//   node run-ab.mjs [--models opus,haiku] [--arms base,context,rule,both] [--n T1=3,T2=2,T3=2] [--jobs 4]
//
// Appends one line per finished run to results.jsonl; re-running skips runs already recorded.
// The patch arms target the fork's skills (skills/using-superpowers as built at 0914ea7), so run that
// mode from a fork commit.
//
// Benchmark mode (benchmark/run.mjs drives it): arms from a plugin-arms file, nothing patched, results
// in results-benchmark.jsonl. `--n 5` gives every scenario 5 runs.
//   node run-ab.mjs --plugin-arms <file> [--models …] [--arms fork,A,AB] [--n 5] [--jobs 4] [--only T1b] [--label main]
//   node run-ab.mjs rows --benchmark [--label main]   (normalized JSONL rows for benchmark/analyze.mjs; no model calls)
// Judge with `node judge.mjs --benchmark [--label main]`. --only takes whole scenario tags (T1 is not
// T1b). --label: results-benchmark-<label>.jsonl and runs/<label>/ for any label but main.
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist } from '../../../release/build-dist.mjs';
import { runScenario } from '../../run.mjs';
import { applyArm } from './arms.mjs';
import { benchmarkRows } from './analyze.mjs';
import { archiveRun, BENCHMARK_RUNS, benchmarkFields, benchmarkFile, infraGuard, readJsonl } from '../../lib/runs.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitRoot = join(here, '..', '..', '..', '..');
const opt = (name, def) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : def; };
const PLUGIN_ARMS = opt('--plugin-arms', null);
const BENCHMARK = Boolean(PLUGIN_ARMS) || process.argv.includes('--benchmark');
const LABEL = opt('--label', 'main');
const resultsFile = BENCHMARK ? benchmarkFile(here, 'results-benchmark', LABEL) : join(here, 'results.jsonl');
const verdictsFile = BENCHMARK ? benchmarkFile(here, 'verdicts-benchmark', LABEL) : join(here, 'verdicts.jsonl');
const tag = (sc) => sc.split('-')[0];
const lines = (f) => readJsonl(f);

// Build once, then one patched copy per arm.
async function patchedDists(arms) {
  const root = mkdtempSync(join(tmpdir(), 'design-context-ab-'));
  const config = JSON.parse(readFileSync(join(kitRoot, 'canonspec', 'kit.config.json'), 'utf8'));
  const baseDist = join(root, 'dist-base-src');
  await buildDist(kitRoot, baseDist, config, { allowPlaceholder: true });
  const SKILLS = ['skills/using-superpowers/SKILL.md', 'skills/spec-grounding/SKILL.md', 'skills/brainstorming/SKILL.md'];
  const kits = {};
  for (const arm of arms) {
    const d = join(root, `dist-${arm}`);
    cpSync(baseDist, d, { recursive: true });
    const files = Object.fromEntries(SKILLS.map((k) => [k, readFileSync(join(d, k), 'utf8')]));
    for (const [k, text] of Object.entries(applyArm(arm, files))) writeFileSync(join(d, k), text);
    kits[arm] = { distDir: d };
  }
  return { root, kits };
}

async function run() {
  const models = opt('--models', 'opus,haiku').split(',');
  const fileArms = PLUGIN_ARMS ? JSON.parse(readFileSync(PLUGIN_ARMS, 'utf8')) : null;
  const arms = opt('--arms', fileArms ? Object.keys(fileArms).join(',') : 'base,context,rule,both').split(',');
  const nArg = opt('--n', 'T1=3,T2=2,T3=2');
  const nPer = /^\d+$/.test(nArg) ? null : Object.fromEntries(nArg.split(',').map((kv) => kv.split('=')).map(([k, v]) => [k, Number(v)]));
  const jobs = Number(opt('--jobs', '4'));
  const only = opt('--only', null)?.split(',');
  const { root, kits } = fileArms
    ? { root: PLUGIN_ARMS, kits: Object.fromEntries(arms.map((a) => { if (!fileArms[a]) throw new Error(`arm ${a} is not in ${PLUGIN_ARMS}`); return [a, { kit: fileArms[a] }]; })) }
    : await patchedDists(arms);

  const scenarios = readdirSync(join(here, 'scenarios')).filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json')).filter((s) => !only || only.includes(tag(s)));
  const done = new Set(lines(resultsFile).map((r) => r.key));
  const queue = [];
  for (const model of models) for (const arm of arms) for (const sc of scenarios) {
    const n = nPer ? nPer[sc.split('-')[0]] ?? 0 : Number(nArg);
    for (let rep = 1; rep <= n; rep++) {
      const key = `${model}|${arm}|${sc}|${rep}`;
      if (!done.has(key)) queue.push({ key, model, arm, sc, rep });
    }
  }
  // Interleave so a stopped run still leaves a balanced sample.
  queue.sort((a, b) => a.rep - b.rep || a.sc.localeCompare(b.sc) || a.arm.localeCompare(b.arm) || a.model.localeCompare(b.model));
  console.log(`${queue.length} run(s) to do, ${jobs} at a time; dists in ${root}`);

  let next = 0;
  const guard = infraGuard();
  async function worker() {
    while (next < queue.length && !guard.stopped) {
      const r = queue[next++];
      const t0 = Date.now();
      try {
        const s = await runScenario(r.sc, { model: r.model, ...kits[r.arm], scenarioFile: join(here, 'scenarios', `${r.sc}.json`) });
        // Limits, API errors, a CLI that never started: not recorded, so a resumed run retries them.
        if (s.infra) { console.log(`infra ${r.key}: ${s.infra} (not recorded)`); guard.record(s.infra); continue; }
        guard.record(null);
        const dir = BENCHMARK ? archiveRun(s.dir, 'design-context', r.key, { changedFiles: s.changedFiles, root: join(BENCHMARK_RUNS, LABEL) }) : s.dir;
        const line = { ...r, dir, costUsd: s.costUsd, turnsRun: s.turnsRun, completed: s.results.every((x) => x.type !== 'isolated' || x.pass), isolated: s.results.find((x) => x.type === 'isolated')?.pass, toolCalls: s.toolCalls, changedFiles: s.changedFiles, secs: Math.round((Date.now() - t0) / 1000), ...(BENCHMARK ? benchmarkFields(fileArms[r.arm], LABEL, s) : { addendumSeen: s.addendumSeen }) };
        appendFileSync(resultsFile, JSON.stringify(line) + '\n');
        console.log(`done ${r.key} $${s.costUsd.toFixed(2)} ${line.secs}s changed=[${(s.changedFiles ?? []).join(' ')}]`);
      } catch (e) {
        console.log(`error ${r.key}: ${e.message} (not recorded)`);
        guard.record(`runner error: ${e.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: jobs }, worker));
  if (guard.stopped) process.exitCode = 3;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv[2] === 'rows') for (const r of benchmarkRows(lines(resultsFile), lines(verdictsFile))) console.log(JSON.stringify(r));
  else await run();
}
