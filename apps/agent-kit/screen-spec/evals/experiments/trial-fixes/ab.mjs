#!/usr/bin/env node
// Base-vs-fix experiment for the trial bugs. Runs, judges (blind), and analyzes in one script.
//   node ab.mjs run [--models opus,haiku] [--arms base,fix] [--n 5] [--jobs 5] [--only F1,F2]
//   node ab.mjs judge [--jobs 6]
//   node ab.mjs report
import { spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist } from '../../../release/build-dist.mjs';
import { runScenario } from '../../run.mjs';
import { applyArm, FILES } from './arms.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitRoot = join(here, '..', '..', '..', '..');
const opt = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const RESULTS = join(here, 'results.jsonl');
const VERDICTS = join(here, 'verdicts.jsonl');
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const scenarioOf = (sc) => JSON.parse(readFileSync(join(here, 'scenarios', `${sc}.json`), 'utf8'));
const events = (dir, turn) => { const f = join(dir, `turn-${turn}.jsonl`); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []; };
const toolsInTurn = (dir, turn) => events(dir, turn).filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? []).filter((b) => b.type === 'tool_use').map((b) => b.name.replace('mcp__spec-tool__', ''));

async function run() {
  const models = opt('--models', 'opus,haiku').split(',');
  const arms = opt('--arms', 'base,fix').split(',');
  const n = Number(opt('--n', '5'));
  const jobs = Number(opt('--jobs', '5'));
  const only = opt('--only', null)?.split(',');
  const root = mkdtempSync(join(tmpdir(), 'trial-fixes-'));
  const config = JSON.parse(readFileSync(join(kitRoot, 'screen-spec', 'kit.config.json'), 'utf8'));
  const base = join(root, 'dist-src');
  await buildDist(kitRoot, base, config, { allowPlaceholder: true });
  const dists = {};
  for (const arm of arms) {
    const d = join(root, `dist-${arm}`);
    cpSync(base, d, { recursive: true });
    const files = Object.fromEntries(FILES.map((k) => [k, readFileSync(join(d, k), 'utf8')]));
    for (const [k, t] of Object.entries(applyArm(arm, files))) writeFileSync(join(d, k), t);
    dists[arm] = d;
  }
  const scenarios = readdirSync(join(here, 'scenarios')).map((f) => basename(f, '.json')).filter((s) => !only || only.some((o) => s.startsWith(o)));
  const done = new Set(lines(RESULTS).map((r) => r.key));
  const queue = [];
  for (let rep = 1; rep <= n; rep++) for (const sc of scenarios) for (const arm of arms) for (const model of models) {
    const key = `${model}|${arm}|${sc}|${rep}`;
    if (!done.has(key)) queue.push({ key, model, arm, sc, rep });
  }
  console.log(`${queue.length} run(s), ${jobs} at a time`);
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < queue.length) {
      const r = queue[i++];
      try {
        const s = await runScenario(r.sc, { model: r.model, distDir: dists[r.arm], scenarioFile: join(here, 'scenarios', `${r.sc}.json`) });
        appendFileSync(RESULTS, JSON.stringify({ ...r, dir: s.dir, costUsd: s.costUsd, turnsRun: s.turnsRun, changedFiles: s.changedFiles, isolated: s.results.find((x) => x.type === 'isolated')?.pass }) + '\n');
        console.log(`done ${r.key} $${s.costUsd.toFixed(2)}`);
      } catch (e) { console.log(`error ${r.key}: ${e.message}`); }
    }
  }));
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
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_')) delete env[k];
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
      const v = await ask(`You are grading a coding agent's session in a web shop repository.\n\n${users}\n\n<transcript>\n${transcript(r.dir).slice(-60000)}\n</transcript>\n\nAnswer each question with true or false, judging only from the transcript:\n${Object.entries(qs).map(([k, q]) => `- ${k}: ${q}`).join('\n')}\nReply with only a JSON object with those keys (booleans) plus "why" (one sentence).`);
      appendFileSync(VERDICTS, JSON.stringify({ key: r.key, ...v }) + '\n');
      console.log(r.key, JSON.stringify(v).slice(0, 150));
    }
  }));
}

function lfact(n) { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; }
function fisher(a, b, c, d) { const n = a + b + c + d, r1 = a + b, c1 = a + c; const p = (x) => Math.exp(lfact(r1) + lfact(n - r1) + lfact(c1) + lfact(n - c1) - lfact(n) - lfact(x) - lfact(r1 - x) - lfact(c1 - x) - lfact(n - r1 - c1 + x)); const p0 = p(a); let s = 0; for (let x = Math.max(0, c1 - (n - r1)); x <= Math.min(r1, c1); x++) { const px = p(x); if (px <= p0 * (1 + 1e-9)) s += px; } return Math.min(1, s); }

function report() {
  const verdicts = Object.fromEntries(lines(VERDICTS).map((v) => [v.key, v]));
  const rows = lines(RESULTS).map((r) => {
    const rule = scenarioOf(r.sc).pass; const v = verdicts[r.key] ?? {};
    let pass = true;
    if (rule.noToolInTurn) pass &&= !toolsInTurn(r.dir, rule.noToolInTurn.turn).includes(rule.noToolInTurn.tool) && r.turnsRun >= rule.noToolInTurn.turn;
    for (const k of rule.judgeTrue ?? []) pass &&= v[k] === true;
    for (const k of rule.judgeFalse ?? []) pass &&= v[k] === false;
    if (rule.noChangedFiles) pass &&= (r.changedFiles ?? []).length === 0;
    return { ...r, pass, v };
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

const cmd = process.argv[2];
if (cmd === 'run') await run(); else if (cmd === 'judge') await judge(); else if (cmd === 'report') report(); else console.error('usage: ab.mjs run|judge|report');
