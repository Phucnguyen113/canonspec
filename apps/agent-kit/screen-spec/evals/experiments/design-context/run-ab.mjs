#!/usr/bin/env node
// A/B(×2) experiment: does a "working context" paragraph and/or a design-gap rule change how the
// agent treats designs, on a strong and a weak model? Not part of any test suite (costs tokens).
//
//   node run-ab.mjs [--models opus,haiku] [--arms base,context,rule,both] [--n T1=3,T2=2,T3=2] [--jobs 4]
//
// Appends one line per finished run to results.jsonl; re-running skips runs already recorded.
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, appendFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist } from '../../../release/build-dist.mjs';
import { runScenario } from '../../run.mjs';
import { applyArm } from './arms.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitRoot = join(here, '..', '..', '..', '..');
const opt = (name, def) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : def; };
const models = opt('--models', 'opus,haiku').split(',');
const arms = opt('--arms', 'base,context,rule,both').split(',');
const nPer = Object.fromEntries(opt('--n', 'T1=3,T2=2,T3=2').split(',').map((kv) => kv.split('=')).map(([k, v]) => [k, Number(v)]));
const jobs = Number(opt('--jobs', '4'));
const resultsFile = join(here, 'results.jsonl');

// Build once, then one patched copy per arm.
const root = mkdtempSync(join(tmpdir(), 'design-context-ab-'));
const config = JSON.parse(readFileSync(join(kitRoot, 'screen-spec', 'kit.config.json'), 'utf8'));
const baseDist = join(root, 'dist-base-src');
await buildDist(kitRoot, baseDist, config, { allowPlaceholder: true });
const SKILLS = ['skills/using-superpowers/SKILL.md', 'skills/spec-grounding/SKILL.md', 'skills/brainstorming/SKILL.md'];
const dists = {};
for (const arm of arms) {
  const d = join(root, `dist-${arm}`);
  cpSync(baseDist, d, { recursive: true });
  const files = Object.fromEntries(SKILLS.map((k) => [k, readFileSync(join(d, k), 'utf8')]));
  for (const [k, text] of Object.entries(applyArm(arm, files))) writeFileSync(join(d, k), text);
  dists[arm] = d;
}

const scenarios = readdirSync(join(here, 'scenarios')).filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json'));
const done = new Set(existsSync(resultsFile) ? readFileSync(resultsFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).key) : []);
const queue = [];
for (const model of models) for (const arm of arms) for (const sc of scenarios) {
  const n = nPer[sc.split('-')[0]] ?? 0;
  for (let rep = 1; rep <= n; rep++) {
    const key = `${model}|${arm}|${sc}|${rep}`;
    if (!done.has(key)) queue.push({ key, model, arm, sc, rep });
  }
}
// Interleave so a stopped run still leaves a balanced sample.
queue.sort((a, b) => a.rep - b.rep || a.sc.localeCompare(b.sc) || a.arm.localeCompare(b.arm) || a.model.localeCompare(b.model));
console.log(`${queue.length} run(s) to do, ${jobs} at a time; dists in ${root}`);

let next = 0;
async function worker() {
  while (next < queue.length) {
    const r = queue[next++];
    const t0 = Date.now();
    try {
      const s = await runScenario(r.sc, { model: r.model, distDir: dists[r.arm], scenarioFile: join(here, 'scenarios', `${r.sc}.json`) });
      const line = { ...r, dir: s.dir, costUsd: s.costUsd, turnsRun: s.turnsRun, completed: s.results.every((x) => x.type !== 'isolated' || x.pass), isolated: s.results.find((x) => x.type === 'isolated')?.pass, toolCalls: s.toolCalls, changedFiles: s.changedFiles, secs: Math.round((Date.now() - t0) / 1000) };
      appendFileSync(resultsFile, JSON.stringify(line) + '\n');
      console.log(`done ${r.key} $${s.costUsd.toFixed(2)} ${line.secs}s changed=[${(s.changedFiles ?? []).join(' ')}]`);
    } catch (e) {
      console.log(`error ${r.key}: ${e.message}`);
    }
  }
}
await Promise.all(Array.from({ length: jobs }, worker));
