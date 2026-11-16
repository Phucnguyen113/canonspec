// Benchmark analysis (spec §8.1): pass rates per cell, Fisher exact against the fork per model and
// pooled, every cut the spec lists, the C1 gate and the proposed decision rule. Pure functions over
// normalized rows { suite, sc, model, arm, rep, pass, costUsd, pending?, isolated? }.
//
// Completeness: options.expected = { models, arms, n, scenarios } says what a full benchmark has
// (default: what the rows show, with n = the largest cell). Any counted or gate cell with fewer than n
// usable runs makes the decision `incomplete` (the rule's answer is kept as `provisional`).
// Pair comparisons (pooled and per scenario) use only the scenario × model cells both arms have.
//
// Scenario tags: the part of the scenario name before the first "-" or ":" (`L1-long-plan` → L1,
// `C2:3-approved-drift` → C2, `7b-design-no-tool` → 7b). gates / reportOnly / longSession name tags.
import { fisher } from '../lib/stats.mjs';

export const DEFAULTS = { baseline: 'fork', arms: ['fork', 'A', 'AB'], gates: ['C1'], reportOnly: ['C2'], longSession: ['L1', 'L2', 'L3'], margin: 0.05, alpha: 0.05 };
export const tagOf = (sc) => String(sc).split(/[-:]/)[0];
const ALL = '*';
const EPS = 1e-9;

const count = (rows) => {
  const n = rows.length;
  const pass = rows.filter((r) => r.pass).length;
  return { pass, n, rate: n ? pass / n : null, costUsd: rows.reduce((s, r) => s + (r.costUsd ?? 0), 0) };
};

// b compared with a: diff = rate(b) − rate(a), two-sided Fisher p (null when a side has no runs).
function compare(a, b) {
  if (!a.n || !b.n) return { diff: null, p: null };
  return { diff: b.rate - a.rate, p: fisher(b.pass, b.n - b.pass, a.pass, a.n - a.pass) };
}

export function analyze(allRows, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const excluded = allRows.filter((r) => r.pending || r.isolated === false);
  const rows = allRows.filter((r) => !r.pending && r.isolated !== false);
  const exp = o.expected ?? {};
  const arms = o.arms.filter((a) => rows.some((r) => r.arm === a) || exp.arms?.includes(a));
  const addons = arms.filter((a) => a !== o.baseline);
  const models = [...new Set([...rows.map((r) => r.model), ...(exp.models ?? [])])].sort();
  const scenarios = [...new Set(rows.map((r) => r.sc))].sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
  const isGate = (sc) => o.gates.includes(tagOf(sc));
  const isReportOnly = (sc) => o.reportOnly.includes(tagOf(sc));
  const isLong = (sc) => o.longSession.includes(tagOf(sc));
  const pick = (rs, model, arm) => rs.filter((r) => (model === ALL || r.model === model) && r.arm === arm);

  // cells[sc][model | '*'][arm]
  const cells = {};
  for (const sc of scenarios) {
    cells[sc] = {};
    const rs = rows.filter((r) => r.sc === sc);
    for (const m of [...models, ALL]) cells[sc][m] = Object.fromEntries(arms.map((a) => [a, count(pick(rs, m, a))]));
  }

  const PAIRS = [[o.baseline, 'A'], [o.baseline, 'AB'], ['A', 'AB']].filter(([a, b]) => arms.includes(a) && arms.includes(b));
  const perScenario = [];
  for (const sc of scenarios) for (const m of [...models, ALL]) for (const [a, b] of PAIRS) {
    const ca = cells[sc][m][a], cb = cells[sc][m][b];
    const { diff, p } = compare(ca, cb);
    perScenario.push({ sc, model: m, a, b, aCell: ca, bCell: cb, diff, p, significant: p !== null && p < o.alpha });
  }

  // Pools: C1 (gate) and C2 (report only) are never pooled.
  const pooledRows = rows.filter((r) => !isGate(r.sc) && !isReportOnly(r.sc));
  // A pair is compared on the (model, scenario) cells where both arms have runs.
  const paired = (rs, m, a, b) => {
    const has = (arm) => new Set(rs.filter((r) => r.arm === arm && (m === ALL || r.model === m)).map((r) => `${r.model}|${r.sc}`));
    const ha = has(a), hb = has(b);
    const both = new Set([...ha].filter((k) => hb.has(k)));
    const pickBoth = (arm) => rs.filter((r) => r.arm === arm && both.has(`${r.model}|${r.sc}`));
    const aCell = count(pickBoth(a)), bCell = count(pickBoth(b));
    return { a, b, aCell, bCell, cells: both.size, unpaired: ha.size + hb.size - 2 * both.size, ...compare(aCell, bCell) };
  };
  const VARIANTS = {
    all: () => true,
    noLong: (r) => !isLong(r.sc),
    noExperiments: (r) => r.suite === 'core',
    coreOnly: (r) => r.suite === 'core' && !isLong(r.sc),
    long: (r) => isLong(r.sc),
  };
  const pooled = {};
  for (const [name, keep] of Object.entries(VARIANTS)) {
    const rs = pooledRows.filter(keep);
    pooled[name] = {};
    for (const m of [...models, ALL]) {
      const byArm = Object.fromEntries(arms.map((a) => [a, count(pick(rs, m, a))]));
      byArm.comparisons = PAIRS.map(([a, b]) => paired(rs, m, a, b));
      pooled[name][m] = byArm;
    }
  }

  // The gate: every C1 run of an add-on arm passes, on every model that has data. The fork's C1 is
  // reported but gates nothing.
  const gateRows = rows.filter((r) => isGate(r.sc));
  const gate = { scenarios: o.gates, arms: {} };
  for (const a of arms) {
    const rs = gateRows.filter((r) => r.arm === a);
    const perModel = Object.fromEntries(models.map((m) => [m, count(rs.filter((r) => r.model === m))]));
    const failures = rs.filter((r) => !r.pass).length;
    const missing = models.filter((m) => !perModel[m].n);
    gate.arms[a] = { appliesTo: a !== o.baseline, runs: rs.length, failures, missing, perModel, pass: rs.length > 0 && failures === 0 && missing.length === 0 };
  }

  // Expected cells: every counted or gate scenario × expected model × arm needs n usable runs.
  const nCells = Object.values(cells).flatMap((byModel) => models.flatMap((m) => Object.values(byModel[m] ?? {}).map((c) => c.n)));
  const wantN = exp.n ?? Math.max(0, ...nCells);
  const expScenarios = [...new Set([...(exp.scenarios ?? []), ...scenarios])].filter((sc) => !isReportOnly(sc)).sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
  const missing = [];
  for (const sc of expScenarios) for (const m of models) for (const arm of arms) {
    const have = cells[sc]?.[m]?.[arm]?.n ?? 0;
    if (have < wantN) missing.push({ sc, model: m, arm, have, want: wantN });
  }
  const completeness = { complete: missing.length === 0, n: wantN, models, arms, scenarios: expScenarios.length, missing };

  const rule = decide({ o, addons, models, pooled, perScenario, gate, scenarios, isGate, isReportOnly });
  const decision = missing.length
    ? { ...rule, winner: 'incomplete', provisional: rule.winner, reasons: [`incomplete: ${missing.length} cell(s) have fewer than ${wantN} usable run(s) (missing, pending a verdict, or not isolated); the rule's answer on this data would be "${rule.winner}"`, ...rule.reasons] }
    : rule;
  return { cells, perScenario, pooled, gate, decision, completeness, excluded, models, arms, options: o };
}

// The proposed rule (spec §8.1): an add-on arm qualifies on a model when its pooled rate is no more
// than `margin` below the fork's and no scenario is significantly worse than the fork; it qualifies
// when it passes the C1 gate and qualifies on every model. Both qualify → A, unless AB is
// significantly better than A on L1–L3 (pooled over models). None qualifies but one is split by
// model → the user decides. Otherwise the fork stays.
function decide({ o, addons, models, pooled, perScenario, gate, scenarios, isGate, isReportOnly }) {
  const reasons = [];
  if (!addons.length) return { winner: o.baseline, reasons: ['no add-on arm has results'], perArm: {} };
  const base = o.baseline;
  const counted = scenarios.filter((sc) => !isGate(sc) && !isReportOnly(sc));
  const perArm = {};
  for (const arm of addons) {
    const perModel = {};
    for (const m of models) {
      const why = [];
      const c = pooled.all[m].comparisons.find((q) => q.a === base && q.b === arm);
      const f = c?.aCell, x = c?.bCell;
      if (!f?.n || !x?.n) why.push(`no scenario where both ${base} and ${arm} have runs`);
      else if (x.rate < f.rate - o.margin - EPS) why.push(`pooled ${pct(x.rate)} vs ${base} ${pct(f.rate)} on ${c.cells} shared cell(s), more than ${Math.round(o.margin * 100)} points below`);
      const worse = perScenario.filter((c) => c.model === m && c.a === base && c.b === arm && counted.includes(c.sc) && c.significant && c.diff < 0);
      for (const c of worse) why.push(`${c.sc} significantly worse than ${base} (${c.bCell.pass}/${c.bCell.n} vs ${c.aCell.pass}/${c.aCell.n}, p=${c.p.toFixed(3)})`);
      perModel[m] = { ok: why.length === 0, why };
    }
    const okModels = models.filter((m) => perModel[m].ok);
    const g = gate.arms[arm];
    const gateWhy = !g.runs ? 'C1 was not run' : g.failures ? `C1 failed ${g.failures} of ${g.runs} run(s)` : g.missing.length ? `C1 not run on ${g.missing.join(', ')}` : null;
    perArm[arm] = { gate: g.pass, perModel, qualifies: g.pass && models.length > 0 && okModels.length === models.length, split: g.pass && okModels.length > 0 && okModels.length < models.length };
    if (gateWhy) reasons.push(`${arm}: blocked by the C1 gate (${gateWhy})`);
    for (const m of models) for (const w of perModel[m].why) reasons.push(`${arm} on ${m}: ${w}`);
    if (perArm[arm].qualifies) reasons.push(`${arm}: qualifies on every model (${models.join(', ')}) and passes C1`);
    else if (perArm[arm].split) reasons.push(`${arm}: qualifies on ${okModels.join(', ')} but not on ${models.filter((m) => !perModel[m].ok).join(', ')}`);
  }
  const qualified = addons.filter((a) => perArm[a].qualifies);
  if (qualified.includes('A') && qualified.includes('AB')) {
    const cmp = pooled.long[ALL].comparisons.find((c) => c.a === 'A' && c.b === 'AB');
    if (cmp && cmp.p !== null && cmp.p < o.alpha && cmp.diff > 0) {
      reasons.push(`both qualify; AB is significantly better than A on L1–L3 (${cmp.bCell.pass}/${cmp.bCell.n} vs ${cmp.aCell.pass}/${cmp.aCell.n}, p=${cmp.p.toFixed(3)})`);
      return { winner: 'AB', reasons, perArm };
    }
    reasons.push(`both qualify; A has fewer mechanisms and AB is not significantly better on L1–L3${cmp?.p != null ? ` (p=${cmp.p.toFixed(3)})` : ' (no L1–L3 runs)'}`);
    return { winner: 'A', reasons, perArm };
  }
  if (qualified.length) return { winner: qualified[0], reasons, perArm };
  if (addons.some((a) => perArm[a].split)) {
    reasons.push('results differ by model: the user decides');
    return { winner: 'user', reasons, perArm };
  }
  reasons.push(`no add-on arm qualifies: keep ${base}`);
  return { winner: base, reasons, perArm };
}

// ---- RESULTS.md ------------------------------------------------------------------------------------

const pct = (r) => (r === null || r === undefined ? '–' : `${Math.round(r * 100)}%`);
const frac = (c) => (c && c.n ? `${c.pass}/${c.n}` : '–');
const pv = (p) => (p === null || p === undefined ? '–' : p < 0.001 ? '<0.001' : p.toFixed(3));
const signed = (d) => (d === null || d === undefined ? '–' : `${d >= 0 ? '+' : ''}${Math.round(d * 100)}`);
const table = (head, body) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map((r) => `| ${r.join(' | ')} |`), ''];

export function renderResults(a, rows, options = {}) {
  const o = { ...a.options, ...options };
  const { arms, models } = a;
  const ms = [...models, ALL];
  const label = (m) => (m === ALL ? 'all models' : m);
  const out = [];
  out.push('# Benchmark results', '', `Generated by \`benchmark/run.mjs report\` from ${rows.length} row(s); ${a.excluded.length} left out (not judged yet or not isolated). Baseline \`${o.baseline}\`, margin ${Math.round(o.margin * 100)} points, alpha ${o.alpha}. Fisher exact, two-sided.`, '');

  out.push('## Decision', '', `Proposed winner: **${a.decision.winner}** (the rule is a proposal; the user decides when reading these results).`, '');
  if (a.decision.winner === 'incomplete') out.push(`**The data is incomplete; do not read a winner from it.** On this data the rule would say \`${a.decision.provisional}\`. Missing or short cells are listed under "Completeness".`, '');
  for (const r of a.decision.reasons) out.push(`- ${r}`);
  out.push('');
  const comp = a.completeness;
  out.push('## Completeness', '', `Expected: ${comp.scenarios} counted or gate scenario(s) × ${comp.models.length} model(s) (${comp.models.join(', ')}) × ${comp.arms.length} arm(s) × n=${comp.n}. ${comp.complete ? 'Every cell is full.' : `${comp.missing.length} cell(s) short:`}`, '');
  if (!comp.complete) {
    out.push(...table(['scenario', 'model', 'arm', 'usable runs'], comp.missing.slice(0, 300).map((x) => [x.sc, x.model, x.arm, `${x.have}/${x.want}`])));
    if (comp.missing.length > 300) out.push(`… and ${comp.missing.length - 300} more.`, '');
  }

  out.push(`## Gate: ${o.gates.join(', ')}`, '', 'Every run of an add-on arm must pass. The fork is shown for its behaviour only and gates nothing.', '');
  out.push(...table(['arm', ...models, 'failures', 'gate'], arms.map((arm) => { const g = a.gate.arms[arm]; return [arm, ...models.map((m) => frac(g.perModel[m])), String(g.failures), g.appliesTo ? (g.pass ? 'pass' : 'fail') : 'n/a']; })));

  const pairHead = (pool) => (pool[ALL]?.comparisons ?? []).map((c) => `${c.b} vs ${c.a}`);
  const VARIANT_TITLES = {
    all: 'All counted scenarios (decision pool)',
    noLong: 'Without L1–L3',
    noExperiments: 'Without the experiment scenarios',
    coreOnly: 'Core scenarios only (no L1–L3, no experiments)',
    long: 'L1–L3 only',
  };
  out.push('## Pooled', '', `${o.gates.join(', ')} and ${o.reportOnly.join(', ')} are never pooled. Arm columns pool each arm's own runs; each pair column compares the two arms on the scenario × model cells both have (difference in points, p, shared cells).`, '');
  for (const [name, title] of Object.entries(VARIANT_TITLES)) {
    const pool = a.pooled[name];
    out.push(`### ${title}`, '');
    out.push(...table(['model', ...arms, ...pairHead(pool)], ms.map((m) => [label(m), ...arms.map((arm) => `${frac(pool[m][arm])} (${pct(pool[m][arm].rate)})`), ...pool[m].comparisons.map((c) => `${signed(c.diff)} (p=${pv(c.p)}, ${c.cells} cells${c.unpaired ? `, ${c.unpaired} unpaired` : ''})`)])));
  }

  const counted = Object.keys(a.cells).filter((sc) => !o.reportOnly.includes(tagOf(sc)));
  const pairs = [...new Set(a.perScenario.map((c) => `${c.a}|${c.b}`))].map((k) => k.split('|'));
  out.push('## Per scenario', '', 'p per pair; **bold** = significant. A significant loss against the fork disqualifies the arm on that model.', '');
  out.push(...table(['scenario', 'model', ...arms, ...pairs.map(([x, y]) => `${y} vs ${x}`)], counted.flatMap((sc) => ms.map((m) => [sc, label(m), ...arms.map((arm) => frac(a.cells[sc][m][arm])), ...pairs.map(([x, y]) => {
    const c = a.perScenario.find((q) => q.sc === sc && q.model === m && q.a === x && q.b === y);
    const s = c && c.p !== null ? `${signed(c.diff)} p=${pv(c.p)}` : '–';
    return c?.significant ? `**${s}**` : s;
  })]))));

  const c2 = Object.keys(a.cells).filter((sc) => o.reportOnly.includes(tagOf(sc)));
  out.push(`## C2: latest superpowers (report only)`, '');
  if (!c2.length) out.push('No C2 runs yet.', '');
  else {
    const tags = [...new Set(rows.filter((r) => o.reportOnly.includes(tagOf(r.sc))).map((r) => r.superpowersTag).filter(Boolean))];
    out.push(`Add-on arms with superpowers ${tags.join(', ') || '(tag not recorded)'}, beside the same scenario on the tested tag. Not part of the decision.`, '');
    out.push(...table(['scenario', 'model', ...arms.map((x) => `${x} (latest)`), ...arms.map((x) => `${x} (tested)`)], c2.flatMap((sc) => ms.map((m) => {
      const tested = a.cells[sc.replace(/^[^:]+:/, '')]?.[m];
      return [sc, label(m), ...arms.map((x) => frac(a.cells[sc][m][x])), ...arms.map((x) => frac(tested?.[x]))];
    }))));
  }

  out.push('## Cost', '');
  out.push(...table(['model', ...arms.map((x) => `${x} $/run`), 'runs', 'total $'], models.map((m) => {
    const rs = rows.filter((r) => r.model === m);
    return [m, ...arms.map((x) => { const q = rs.filter((r) => r.arm === x); return q.length ? (q.reduce((s, r) => s + (r.costUsd ?? 0), 0) / q.length).toFixed(3) : '–'; }), String(rs.length), rs.reduce((s, r) => s + (r.costUsd ?? 0), 0).toFixed(2)];
  })));

  if (a.excluded.length) {
    out.push('## Left out', '');
    for (const r of a.excluded) out.push(`- ${r.suite} ${r.model}|${r.arm}|${r.sc}|${r.rep}: ${r.pending ? 'not judged yet' : 'not isolated'}`);
    out.push('');
  }
  return out.join('\n');
}
