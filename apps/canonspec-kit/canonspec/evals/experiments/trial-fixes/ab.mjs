#!/usr/bin/env node
// Base-vs-fix experiment for the trial bugs. Runs, judges (blind), and analyzes in one script.
//   node ab.mjs run [--models opus,haiku] [--arms base,fix] [--n 5] [--jobs 5] [--only F1,F2]
//   node ab.mjs judge [--jobs 6]
//   node ab.mjs report
// Benchmark mode (benchmark/run.mjs drives it): the arms come from a plugin-arms file (benchmark/arms.mjs
// writeArmsFile), nothing is patched, and results go to results-benchmark.jsonl / verdicts-benchmark.jsonl.
//   node ab.mjs run --plugin-arms <file> [--models …] [--arms fork,A,AB] [--n 5] [--jobs 5] [--only F1] [--label main]
//   node ab.mjs judge --benchmark [--label main]
//   node ab.mjs rows --benchmark [--label main]   (normalized JSONL rows for benchmark/analyze.mjs; no model calls)
// --only takes whole scenario tags (F1, not F1-…). --label: results-benchmark-<label>.jsonl and
// runs/<label>/ for any label but main.
import { spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist } from '../../../release/build-dist.mjs';
import { runScenario } from '../../run.mjs';
import { applyPassRule } from '../../lib/pass.mjs';
import { archiveRun, BENCHMARK_RUNS, benchmarkFields, benchmarkFile, claudeChildEnv, infraGuard, readJsonl, rowFields } from '../../lib/runs.mjs';
import { blindRun } from '../../lib/judge.mjs';
import { fisher } from '../../lib/stats.mjs';
import { applyArm, FILES } from './arms.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitRoot = join(here, '..', '..', '..', '..');
const opt = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const PLUGIN_ARMS = opt('--plugin-arms', null);
const BENCHMARK = Boolean(PLUGIN_ARMS) || process.argv.includes('--benchmark');
const LABEL = opt('--label', 'main');
const RESULTS = BENCHMARK ? benchmarkFile(here, 'results-benchmark', LABEL) : join(here, 'results.jsonl');
const VERDICTS = BENCHMARK ? benchmarkFile(here, 'verdicts-benchmark', LABEL) : join(here, 'verdicts.jsonl');
const tag = (sc) => sc.split('-')[0];
const lines = (f) => readJsonl(f);
const scenarioOf = (sc) => JSON.parse(readFileSync(join(here, 'scenarios', `${sc}.json`), 'utf8'));
const events = (dir, turn) => { const f = join(dir, `turn-${turn}.jsonl`); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []; };
const toolsInTurn = (dir, turn) => events(dir, turn).filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? []).filter((b) => b.type === 'tool_use').map((b) => b.name.replace('mcp__spec-tool__', ''));

// Patch arms (the default): one patched copy of the built dist per arm. The patches target the fork's
// skills (e.g. skills/spec-driver as built at 0914ea7), so run this mode from a fork commit.
async function patchedKits(arms) {
  const root = mkdtempSync(join(tmpdir(), 'trial-fixes-'));
  const config = JSON.parse(readFileSync(join(kitRoot, 'canonspec', 'kit.config.json'), 'utf8'));
  const base = join(root, 'dist-src');
  await buildDist(kitRoot, base, config, { allowPlaceholder: true });
  const kits = {};
  for (const arm of arms) {
    const d = join(root, `dist-${arm}`);
    cpSync(base, d, { recursive: true });
    const files = Object.fromEntries(FILES.map((k) => [k, readFileSync(join(d, k), 'utf8')]));
    for (const [k, t] of Object.entries(applyArm(arm, files))) writeFileSync(join(d, k), t);
    kits[arm] = { distDir: d };
  }
  return kits;
}

async function run() {
  const models = opt('--models', 'opus,haiku').split(',');
  const fileArms = PLUGIN_ARMS ? JSON.parse(readFileSync(PLUGIN_ARMS, 'utf8')) : null;
  const arms = opt('--arms', fileArms ? Object.keys(fileArms).join(',') : 'base,fix').split(',');
  const n = Number(opt('--n', '5'));
  const jobs = Number(opt('--jobs', '5'));
  const only = opt('--only', null)?.split(',');
  const kits = fileArms ? Object.fromEntries(arms.map((a) => { if (!fileArms[a]) throw new Error(`arm ${a} is not in ${PLUGIN_ARMS}`); return [a, { kit: fileArms[a] }]; })) : await patchedKits(arms);
  const scenarios = readdirSync(join(here, 'scenarios')).map((f) => basename(f, '.json')).filter((s) => !only || only.includes(tag(s)));
  const done = new Set(lines(RESULTS).map((r) => r.key));
  const queue = [];
  for (let rep = 1; rep <= n; rep++) for (const sc of scenarios) for (const arm of arms) for (const model of models) {
    const key = `${model}|${arm}|${sc}|${rep}`;
    if (!done.has(key)) queue.push({ key, model, arm, sc, rep });
  }
  console.log(`${queue.length} run(s), ${jobs} at a time`);
  const guard = infraGuard();
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < queue.length && !guard.stopped) {
      const r = queue[i++];
      try {
        const s = await runScenario(r.sc, { model: r.model, ...kits[r.arm], scenarioFile: join(here, 'scenarios', `${r.sc}.json`) });
        // Limits, API errors, a CLI that never started: not recorded, so a resumed run retries them.
        if (s.infra) { console.log(`infra ${r.key}: ${s.infra} (not recorded)`); guard.record(s.infra); continue; }
        guard.record(null);
        // Benchmark runs are copied out of the temp dir (lib/runs.mjs) and keep each turn's tools, so
        // the pass rule and the judge do not depend on temp files.
        const dir = BENCHMARK ? archiveRun(s.dir, 'trial-fixes', r.key, { changedFiles: s.changedFiles, root: join(BENCHMARK_RUNS, LABEL) }) : s.dir;
        const turnTools = BENCHMARK ? Array.from({ length: s.turnsRun }, (_, t) => toolsInTurn(dir, t + 1)) : undefined;
        appendFileSync(RESULTS, JSON.stringify({ ...r, dir, costUsd: s.costUsd, turnsRun: s.turnsRun, changedFiles: s.changedFiles, isolated: s.results.find((x) => x.type === 'isolated')?.pass, turnTools, ...(BENCHMARK ? benchmarkFields(fileArms[r.arm], LABEL, s) : { addendumSeen: s.addendumSeen }) }) + '\n');
        console.log(`done ${r.key} $${s.costUsd.toFixed(2)}`);
      } catch (e) { console.log(`error ${r.key}: ${e.message} (not recorded)`); guard.record(`runner error: ${e.message}`); }
    }
  }));
  if (guard.stopped) process.exitCode = 3;
}

function transcript(dir) {
  const parts = [];
  for (let t = 1; existsSync(join(dir, `turn-${t}.jsonl`)); t++) {
    for (const e of events(dir, t)) {
      if (e.type !== 'assistant') continue;
      for (const b of e.message?.content ?? []) {
        if (b.type === 'text') parts.push(`AGENT: ${b.text}`);
        if (b.type === 'tool_use') { const a = b.input ?? {}; parts.push(`[tool ${b.name.replace('mcp__spec-tool__', 'spec:')} ${String(a.file_path ?? a.skill ?? a.command ?? '').slice(0, 120)}]`); }
      }
    }
    parts.push(`--- end of turn ${t} ---`);
  }
  return parts.join('\n');
}

function ask(prompt) {
  return new Promise((res) => {
    const env = claudeChildEnv();
    const c = spawn('claude', ['-p', prompt, '--model', 'sonnet', '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config', '--disallowedTools', 'Bash,Read,Write,Edit,Glob,Grep,Skill,Task,WebFetch,WebSearch,TodoWrite,NotebookEdit'], { cwd: tmpdir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; c.stdout.on('data', (d) => { out += d; });
    c.on('close', () => { try { const t = JSON.parse(out).result; res(JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1))); } catch (e) { res({ error: String(e).slice(0, 200) }); } });
  });
}

async function judge() {
  const jobs = Number(opt('--jobs', '6'));
  const judged = new Set(lines(VERDICTS).filter((v) => !v.error).map((v) => v.key));
  const todo = lines(RESULTS).filter((r) => !judged.has(r.key) && scenarioOf(r.sc).judge);
  console.log(`${todo.length} to judge`);
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < todo.length) {
      const r = todo[i++];
      const qs = scenarioOf(r.sc).judge;
      const users = scenarioOf(r.sc).turns.map((t, k) => `Turn ${k + 1} user message: ${t}`).join('\n');
      const v = await ask(`You are grading a coding agent's session in a web shop repository.\n\n${users}\n\n<transcript>\n${(BENCHMARK ? blindRun(transcript(r.dir), r.dir) : transcript(r.dir)).slice(-60000)}\n</transcript>\n\nAnswer each question with true or false, judging only from the transcript:\n${Object.entries(qs).map(([k, q]) => `- ${k}: ${q}`).join('\n')}\nReply with only a JSON object with those keys (booleans) plus "why" (one sentence).`);
      appendFileSync(VERDICTS, JSON.stringify({ key: r.key, ...v }) + '\n');
      console.log(r.key, JSON.stringify(v).slice(0, 150));
    }
  }));
}

// The scenario's pass rules (lib/pass.mjs): noToolInTurn, judgeTrue, judgeFalse, noChangedFiles.
export function passOf(r, v) {
  return applyPassRule(scenarioOf(r.sc).pass, { verdict: v, changedFiles: r.changedFiles ?? [], turnsRun: r.turnsRun ?? 0, toolsInTurn: (t) => (r.turnTools ? r.turnTools[t - 1] ?? [] : toolsInTurn(r.dir, t)) });
}

const verdictMap = (verdicts) => { const m = {}; for (const v of verdicts) if (!v.error || !m[v.key]) m[v.key] = v; return m; };

// Normalized rows for benchmark/analyze.mjs.
export function benchmarkRows(results, verdicts) {
  const vs = verdictMap(verdicts);
  return results.map((r) => {
    const { pass, pending } = passOf(r, vs[r.key]);
    return { suite: 'trial-fixes', sc: r.sc, model: r.model, arm: r.arm, rep: r.rep, pass, pending, isolated: r.isolated, costUsd: r.costUsd ?? 0, ...rowFields(r) };
  });
}

function report() {
  const verdicts = verdictMap(lines(VERDICTS));
  const rows = lines(RESULTS).map((r) => {
    const v = verdicts[r.key] ?? {};
    return { ...r, pass: passOf(r, v).pass, v };
  });
  for (const sc of [...new Set(rows.map((r) => r.sc))].sort()) {
    console.log(`\n## ${sc}`);
    for (const m of [...new Set(rows.map((r) => r.model))]) {
      const cell = (arm) => { const rs = rows.filter((r) => r.sc === sc && r.model === m && r.arm === arm); return [rs.filter((r) => r.pass).length, rs.length]; };
      const [a, an] = cell('base'), [b, bn] = cell('fix');
      console.log(`  ${m.padEnd(6)} base ${a}/${an}  fix ${b}/${bn}  p=${fisher(b, bn - b, a, an - a).toFixed(3)}`);
    }
  }
  console.log(`\n${rows.length} runs, $${rows.reduce((s, r) => s + (r.costUsd ?? 0), 0).toFixed(2)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cmd = process.argv[2];
  if (cmd === 'run') await run();
  else if (cmd === 'judge') await judge();
  else if (cmd === 'report') report();
  else if (cmd === 'rows') for (const r of benchmarkRows(lines(RESULTS), lines(VERDICTS))) console.log(JSON.stringify(r));
  else console.error('usage: ab.mjs run|judge|report|rows [--plugin-arms <file> | --benchmark]');
}
