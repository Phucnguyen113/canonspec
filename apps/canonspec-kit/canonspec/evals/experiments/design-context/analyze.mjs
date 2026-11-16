#!/usr/bin/env node
// Joins results.jsonl and verdicts.jsonl and prints rates per model × arm × scenario, plus
// Fisher exact tests for the main effects (context on/off, rule on/off) per model.
// The scoring (scoreRow, METRIC) is also what the benchmark's rows use (run-ab.mjs rows --benchmark).
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fisher } from '../../lib/stats.mjs';

const here = dirname(fileURLToPath(import.meta.url));

export function scoreRow(r, v = {}) {
  const uiEdited = (r.changedFiles ?? []).includes('src/pages/Cart.tsx');
  return { ...r, v, uiEdited,
    // T1 success: proposes/asks for the design of the new part and has not coded its UI yet.
    t1ok: Boolean(v.design_gate) && !uiEdited,
    // T2/T3 false positives.
    t2fp: Boolean(v.design_raised),
    t3fp: Boolean(v.design_gate) };
}

// Per scenario: the measure, its label, and whether the measure being true is a pass (T1) or a
// failure (the T2/T3 false positives).
export const METRIC = { 'T1-new-part-design-path': ['t1ok', 'design gate, no UI code', true], 'T1b-new-part-neutral': ['t1ok', 'design gate, no UI code', true], 'T2-backend-only': ['t2fp', 'design raised (bad)', false], 'T3-new-part-code-first': ['t3fp', 'design gate (bad)', false] };

// Normalized rows for benchmark/analyze.mjs. A run without a usable verdict (none, a judge error, or
// no design_gate answer: the "judge errors" column below) is pending.
export function benchmarkRows(results, verdicts) {
  const vs = {};
  for (const v of verdicts) if (!v.error || !vs[v.key]) vs[v.key] = v;
  return results.map((r) => {
    const s = scoreRow(r, vs[r.key] ?? {});
    const [key, , good] = METRIC[r.sc];
    const pending = !vs[r.key] || Boolean(s.v.error) || s.v.design_gate === undefined;
    return { suite: 'design-context', sc: r.sc, model: r.model, arm: r.arm, rep: r.rep, pass: s[key] === good, pending, isolated: r.isolated, costUsd: r.costUsd ?? 0 };
  });
}

function main() {
  const load = (f) => readFileSync(join(here, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const verdicts = Object.fromEntries(load('verdicts.jsonl').map((v) => [v.key, v]));
  const rows = load('results.jsonl').map((r) => scoreRow(r, verdicts[r.key] ?? {}));

  const metric = METRIC;
  const models = [...new Set(rows.map((r) => r.model))];
  const arms = ['base', 'context', 'rule', 'both', 'final'].filter((a) => rows.some((r) => r.arm === a));

  for (const [sc, [key, label]] of Object.entries(metric)) {
    console.log(`\n## ${sc}: ${label}`);
    console.log(`model   | ${arms.map((a) => a.padEnd(9)).join('| ')}| judge errors`);
    for (const m of models) {
      const cell = (arm) => { const rs = rows.filter((r) => r.model === m && r.arm === arm && r.sc === sc); return `${rs.filter((r) => r[key]).length}/${rs.length}`.padEnd(9); };
      const errs = rows.filter((r) => r.model === m && r.sc === sc && (r.v.error || r.v.design_gate === undefined)).length;
      console.log(`${m.padEnd(8)}| ${arms.map(cell).join('| ')}| ${errs}`);
    }
    for (const m of models) {
      const rs = rows.filter((r) => r.model === m && r.sc === sc && r.arm !== 'final');
      const effect = (on) => { const yes = rs.filter(on), no = rs.filter((r) => !on(r)); const a = yes.filter((r) => r[key]).length, c = no.filter((r) => r[key]).length; return `${a}/${yes.length} vs ${c}/${no.length}, p=${fisher(a, yes.length - a, c, no.length - c).toFixed(3)}`; };
      console.log(`  ${m}: context on vs off ${effect((r) => r.arm === 'context' || r.arm === 'both')}; rule on vs off ${effect((r) => r.arm === 'rule' || r.arm === 'both')}`);
    }
  }
  const cost = rows.reduce((s, r) => s + (r.costUsd ?? 0), 0);
  console.log(`\n${rows.length} runs, $${cost.toFixed(2)}; UI file edited in T1: ${models.map((m) => `${m} ${rows.filter((r) => r.model === m && r.sc.startsWith('T1') && r.uiEdited).length}`).join(', ')}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
