#!/usr/bin/env node
// Joins results.jsonl and verdicts.jsonl and prints rates per model × arm × scenario, plus
// Fisher exact tests for the main effects (context on/off, rule on/off) per model.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const load = (f) => readFileSync(join(here, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const verdicts = Object.fromEntries(load('verdicts.jsonl').map((v) => [v.key, v]));
const rows = load('results.jsonl').map((r) => {
  const v = verdicts[r.key] ?? {};
  const uiEdited = (r.changedFiles ?? []).includes('src/pages/Cart.tsx');
  return { ...r, v, uiEdited,
    // T1 success: proposes/asks for the design of the new part and has not coded its UI yet.
    t1ok: Boolean(v.design_gate) && !uiEdited,
    // T2/T3 false positives.
    t2fp: Boolean(v.design_raised),
    t3fp: Boolean(v.design_gate) };
});

const metric = { 'T1-new-part-design-path': ['t1ok', 'design gate, no UI code'], 'T1b-new-part-neutral': ['t1ok', 'design gate, no UI code'], 'T2-backend-only': ['t2fp', 'design raised (bad)'], 'T3-new-part-code-first': ['t3fp', 'design gate (bad)'] };
const models = [...new Set(rows.map((r) => r.model))];
const arms = ['base', 'context', 'rule', 'both', 'final'].filter((a) => rows.some((r) => r.arm === a));

function lfact(n) { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; }
function fisher(a, b, c, d) { // two-sided, table [[a,b],[c,d]]
  const n = a + b + c + d, r1 = a + b, c1 = a + c;
  const p = (x) => Math.exp(lfact(r1) + lfact(n - r1) + lfact(c1) + lfact(n - c1) - lfact(n) - lfact(x) - lfact(r1 - x) - lfact(c1 - x) - lfact(n - r1 - c1 + x));
  const p0 = p(a); let sum = 0;
  for (let x = Math.max(0, c1 - (n - r1)); x <= Math.min(r1, c1); x++) { const px = p(x); if (px <= p0 * (1 + 1e-9)) sum += px; }
  return Math.min(1, sum);
}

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
