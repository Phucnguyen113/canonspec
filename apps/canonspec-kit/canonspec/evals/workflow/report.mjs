// The workflow benchmark's report (spec §6): per scenario, a table model × arm with median [min–max]
// for the costs and the outcomes, "consistent" differences (one arm lower or higher than another in
// every pairing of their runs), a trade-offs paragraph made of numbers and "more/less" only, and the
// runs to look at by hand. No verdict: the user decides.
//
// rows: workflow/run.mjs scoreRow objects (one per recorded run). Multi-session rows (M1, report-multi.mjs
// scoreMultiRow, kind "multi-session") are left out of the S tables and rendered as their own section.
import { renderMultiResults } from './report-multi.mjs';

export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// { median, min, max, n } of the numbers in xs (null and undefined left out), or null for none.
export function summarize(xs) {
  const v = xs.filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (!v.length) return null;
  return { median: median(v), min: Math.min(...v), max: Math.max(...v), n: v.length };
}

// 'lower' when every value of a is lower than every value of b (every pairing of their runs),
// 'higher' when every one is higher, else null. Needs at least one value on each side.
export function consistentDirection(a, b) {
  const x = a.filter((v) => typeof v === 'number' && Number.isFinite(v));
  const y = b.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!x.length || !y.length) return null;
  if (Math.max(...x) < Math.min(...y)) return 'lower';
  if (Math.min(...x) > Math.max(...y)) return 'higher';
  return null;
}

// pass / (pass + fail): not_checkable items count neither way.
export const share = (c) => (c && c.pass + (c.fail ?? c.total - c.pass) > 0 ? c.pass / (c.pass + (c.fail ?? c.total - c.pass)) : null);
const specClear = (s) => (s && !s.none && s.clear + s.vague + s.missing > 0 ? s.clear / (s.clear + s.vague + s.missing) : null);

const tokensFmt = (x) => (x >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : x >= 1e3 ? `${Math.round(x / 1e3)}k` : String(Math.round(x)));
const usdFmt = (x) => `$${x.toFixed(2)}`;
const minFmt = (x) => `${(x / 60000).toFixed(1)} min`;
const intFmt = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const pctFmt = (x) => `${Math.round(x * 100)}%`;
const scoreFmt = (x) => x.toFixed(2);

// Cost measures: over finished runs (a run that did not finish is listed apart with its own numbers).
export const COST_METRICS = [
  { id: 'tokens', label: 'tokens (total)', get: (r) => r.tokens?.total, fmt: tokensFmt },
  { id: 'output', label: 'output tokens', get: (r) => r.tokens?.output, fmt: tokensFmt },
  { id: 'cost', label: 'cost', get: (r) => r.costUsd, fmt: usdFmt },
  { id: 'time', label: 'time', get: (r) => r.durationMs, fmt: minFmt },
  { id: 'userTurns', label: 'user turns', get: (r) => r.userTurns, fmt: intFmt },
];
// Outcome measures: over every run that has the score (an unfinished run scores what it scored).
export const OUTCOME_METRICS = [
  { id: 'features', label: 'features', get: (r) => share(r.features), fmt: pctFmt },
  { id: 'regressions', label: 'nothing broken', get: (r) => share(r.regressions), fmt: pctFmt },
  { id: 'fixtureTests', label: 'fixture tests', get: (r) => share(r.fixtureTests), fmt: pctFmt },
  { id: 'design', label: 'design', get: (r) => r.design, fmt: scoreFmt },
  { id: 'specClear', label: 'spec goals clear', get: (r) => specClear(r.spec), fmt: pctFmt },
  { id: 'sync', label: 'in sync', get: (r) => share(r.sync), fmt: pctFmt },
  { id: 'scopeFiles', label: 'files outside scope', get: (r) => r.scopeFiles, fmt: intFmt },
];
const ALL_METRICS = [...COST_METRICS, ...OUTCOME_METRICS];

// One table cell: median [min–max] of m.get over rows (m.fmt formats), "–" for none.
export const cell = (rows, m) => {
  const s = summarize(rows.map(m.get));
  if (!s) return '–';
  return s.n === 1 || s.min === s.max ? `${m.fmt(s.median)}${s.n > 1 ? ` (n=${s.n})` : ''}` : `${m.fmt(s.median)} [${m.fmt(s.min)}–${m.fmt(s.max)}]`;
};

const ARM_ORDER = ['bare', 'sp', 'kit'];
const MODEL_ORDER = ['sonnet', 'opus'];
const SCENARIO_ORDER = ['S1', 'S2', 'S3'];
const byOrder = (order) => (a, b) => (order.indexOf(a) === -1 ? 99 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 99 : order.indexOf(b)) || (a < b ? -1 : a > b ? 1 : 0);
const uniq = (xs, order) => [...new Set(xs)].sort(byOrder(order));

const isFinished = (r) => r.finished === true;
const didNotFinish = (r) => r.finished === false && !r.pending?.includes('examine');

// The arm pairs compared, each later arm against each earlier one (kit vs sp, kit vs bare, sp vs bare).
function armPairs(arms) {
  const out = [];
  for (let i = arms.length - 1; i >= 0; i--) for (let j = i - 1; j >= 0; j--) out.push([arms[i], arms[j]]);
  return out;
}

// Rows the metric applies to for a scenario × model × arm: costs over finished runs, outcomes over all.
const rowsFor = (rows, m) => (COST_METRICS.includes(m) ? rows.filter(isFinished) : rows);

// metrics: the measures compared (the S ones by default; report-multi.mjs passes its own).
export function consistentDifferences(rows, arms, metrics = ALL_METRICS) {
  const out = [];
  for (const m of metrics) {
    for (const [a, b] of armPairs(arms)) {
      const ra = rowsFor(rows.filter((r) => r.arm === a), m);
      const rb = rowsFor(rows.filter((r) => r.arm === b), m);
      const va = ra.map(m.get).filter((v) => typeof v === 'number');
      const vb = rb.map(m.get).filter((v) => typeof v === 'number');
      const dir = consistentDirection(va, vb);
      if (dir) out.push({ metric: m.id, label: m.label, a, b, dir, pairings: va.length * vb.length });
    }
  }
  return out;
}

// One sentence per arm pair: each measure's medians, "more", "less" or "same".
export function tradeOffs(rows, arms) {
  const lines = [];
  for (const [a, b] of armPairs(arms)) {
    const parts = [];
    for (const m of ALL_METRICS) {
      const sa = summarize(rowsFor(rows.filter((r) => r.arm === a), m).map(m.get));
      const sb = summarize(rowsFor(rows.filter((r) => r.arm === b), m).map(m.get));
      if (!sa || !sb) continue;
      const word = sa.median > sb.median ? 'more' : sa.median < sb.median ? 'less' : 'same';
      parts.push(`${m.label} ${word} (${m.fmt(sa.median)} vs ${m.fmt(sb.median)})`);
    }
    const fin = (arm) => { const rs = rows.filter((r) => r.arm === arm && !r.pending?.includes('examine')); return `${rs.filter(isFinished).length}/${rs.length}`; };
    if (parts.length) lines.push(`${a} vs ${b}: finished ${fin(a)} vs ${fin(b)}, ${parts.join(', ')}.`);
  }
  return lines;
}

const isMultiRow = (r) => r.kind === 'multi-session';

// label: the batch label; rows: scoreRow objects (and scoreMultiRow ones); paused: [{ key, step,
// infraRetries }] runs stopped by an infrastructure failure and not recorded yet. The S scenarios
// render from their rows alone; the multi-session rows follow as their own section
// (renderMultiResults). With multi-session rows only: the header, then that section.
export function renderWorkflowResults({ label, rows, paused = [] }) {
  const mRows = rows.filter(isMultiRow);
  const sRows = rows.filter((r) => !isMultiRow(r));
  if (!mRows.length) return renderS({ label, rows: sRows, paused });
  if (!sRows.length) return `${renderS({ label, rows: sRows, paused, headerOnly: true })}\n${renderMultiResults({ rows: mRows, paused })}`;
  return `${renderS({ label, rows: sRows, paused })}\n\n${renderMultiResults({ rows: mRows })}`;
}

function renderS({ label, rows, paused, headerOnly = false }) {
  const out = [];
  out.push(`# Workflow benchmark${label && label !== 'main' ? ` (${label})` : ''}`, '');
  out.push('Claude Code without plugins (`bare`), with superpowers (`sp`), and with superpowers + canonspec-kit (`kit`), on the same tasks with the same simulated person. Spec: `docs/superpowers/specs/2026-11-19-workflow-benchmark-design.md`. Generated by `workflow/run.mjs report`.', '');
  out.push('How to read it:', '');
  out.push('- Each cell is the median over the runs, with [min–max] when they differ. n is small: no significance is claimed.');
  out.push('- Costs (tokens, cost, time, user turns) are over the runs that finished (the examiner started the app and at least one feature item passed). Runs that did not finish are listed apart with their own numbers.');
  out.push('- Time is the harness\'s wall clock per agent turn (it includes turns stopped at the time limit). Cost is the API-equivalent `total_cost_usd`; the simulated person\'s cost is not counted (given apart under each scenario).');
  out.push('- The `kit` arm starts connected to its Canonspec project; the one-time setup is not measured here.');
  out.push('- Features, nothing broken: pass / (pass + fail) of the hidden checklist; items the examiner could not check count neither way and are listed below. Fixture tests: the fixture\'s own tests, minus those the requested change invalidates, run against the examined code. Design: judge score 0–1 from screenshots. Spec goals clear: share of goals stated clearly (runs with no spec are counted apart). In sync: the share of spec/design statements that match the change. Fully in sync (S1, S3): runs where every feature item passed and every spec/design statement matches, out of the runs with both scores. Files outside scope: changed files outside the app code, tests, spec and design folders (and .gitignore).');
  out.push('- "Consistent" means one arm\'s value is lower (or higher) than the other\'s in every pairing of their runs, same scenario and model. Which direction is wanted is for the reader to decide.');
  out.push('- No verdict: the trade-offs are for the user to weigh.', '');
  if (headerOnly) return out.join('\n');

  const hashes = {};
  for (const r of rows) (hashes[r.arm] ??= new Set()).add(`${r.armHash ?? 'none'}${r.kitCommit ? ` (kit ${r.kitCommit})` : ''}`);
  if (rows.length) out.push(`Arm builds: ${uniq(Object.keys(hashes), ARM_ORDER).map((a) => `${a} ${[...hashes[a]].join(', ')}`).join('; ')}.`, '');

  for (const tag of uniq(rows.map((r) => r.scenario), SCENARIO_ORDER)) {
    const srows = rows.filter((r) => r.scenario === tag);
    const models = uniq(srows.map((r) => r.model), MODEL_ORDER);
    const arms = uniq(srows.map((r) => r.arm), ARM_ORDER);
    out.push(`## ${srows[0].scenarioId ?? tag}`, '');
    const pairs = models.flatMap((m) => arms.map((a) => [m, a, srows.filter((r) => r.model === m && r.arm === a)])).filter(([, , rs]) => rs.length);
    out.push(`| Model | Arm | Finished | ${COST_METRICS.map((m) => m.label).join(' | ')} |`, `|---|---|---|${COST_METRICS.map(() => '---').join('|')}|`);
    for (const [m, a, rs] of pairs) {
      const examined = rs.filter((r) => !r.pending?.includes('examine'));
      out.push(`| ${m} | ${a} | ${rs.filter(isFinished).length}/${examined.length}${examined.length < rs.length ? ` (+${rs.length - examined.length} not examined)` : ''} | ${COST_METRICS.map((x) => cell(rs.filter(isFinished), x)).join(' | ')} |`);
    }
    out.push('');
    // Fully in sync (S1/S3): every feature item passed and every sync statement is true.
    const syncScenario = srows.some((r) => typeof r.inSync === 'boolean');
    out.push(`| Model | Arm | ${OUTCOME_METRICS.map((m) => m.label).join(' | ')} | no spec |${syncScenario ? ' fully in sync |' : ''} not checkable |`, `|---|---|${OUTCOME_METRICS.map(() => '---').join('|')}|---|${syncScenario ? '---|' : ''}---|`);
    for (const [m, a, rs] of pairs) {
      const noSpec = rs.filter((r) => r.spec?.none).length;
      const judgedSpec = rs.filter((r) => r.spec).length;
      const nc = rs.reduce((s, r) => s + (r.features?.notCheckable ?? 0) + (r.regressions?.notCheckable ?? 0), 0);
      const syncKnown = rs.filter((r) => typeof r.inSync === 'boolean');
      const fullSync = syncScenario ? ` ${syncKnown.length ? `${syncKnown.filter((r) => r.inSync).length}/${syncKnown.length}` : '–'} |` : '';
      out.push(`| ${m} | ${a} | ${OUTCOME_METRICS.map((x) => cell(rs, x)).join(' | ')} | ${judgedSpec ? `${noSpec}/${judgedSpec}` : '–'} |${fullSync} ${nc} |`);
    }
    out.push('');
    const specTotals = pairs.map(([m, a, rs]) => {
      const withSpec = rs.filter((r) => r.spec && !r.spec.none);
      if (!withSpec.length) return null;
      const t = (k) => withSpec.reduce((s, r) => s + r.spec[k], 0);
      return `${m} ${a} ${t('clear')}/${t('vague')}/${t('missing')}`;
    }).filter(Boolean);
    out.push(`Simulated person's cost, not counted above: ${pairs.map(([m, a, rs]) => `${m} ${a} ${usdFmt(rs.reduce((s, r) => s + (r.simulatorCostUsd ?? 0), 0))}`).join('; ')}.`, '');
    if (specTotals.length) out.push(`Spec goals clear/vague/missing, summed over the runs with a spec: ${specTotals.join('; ')}.`, '');

    out.push('### Consistent differences', '');
    const cons = models.flatMap((m) => consistentDifferences(srows.filter((r) => r.model === m), arms).map((c) => `- ${m}, ${c.label}: ${c.a} ${c.dir} than ${c.b} in all ${c.pairings} pairing(s)`));
    out.push(cons.length ? cons.join('\n') : 'None.', '');

    out.push('### Trade-offs (medians)', '');
    const trade = models.flatMap((m) => tradeOffs(srows.filter((r) => r.model === m), arms).map((l) => `- ${m}, ${l}`));
    out.push(trade.length ? trade.join('\n') : 'Not enough runs to compare.', '');

    const dnf = srows.filter(didNotFinish);
    if (dnf.length) {
      out.push('### Did not finish (tokens shown apart)', '', '| Run | tokens (total) | output tokens | cost | time | user turns | app started |', '|---|---|---|---|---|---|---|');
      for (const r of dnf) out.push(`| ${r.key} | ${r.tokens ? tokensFmt(r.tokens.total) : '–'} | ${r.tokens ? tokensFmt(r.tokens.output) : '–'} | ${typeof r.costUsd === 'number' ? usdFmt(r.costUsd) : '–'} | ${typeof r.durationMs === 'number' ? minFmt(r.durationMs) : '–'} | ${r.userTurns ?? '–'} | ${r.appStarted === false ? 'no' : 'yes'} |`);
      out.push('');
    }
  }

  out.push('## Runs to look at by hand', '');
  const list = (title, items) => { if (items.length) out.push(`### ${title}`, '', ...items.map((x) => `- ${x}`), ''); };
  list('Stopped by an infrastructure failure, not recorded yet', paused.map((p) => `${p.key}: stopped at ${p.step}${p.infraRetries ? `, ${p.infraRetries} stop(s)` : ''}`));
  list('Resumed after an infrastructure failure', rows.filter((r) => r.infraRetries > 0).map((r) => `${r.key}: ${r.infraRetries} stop(s)`));
  list('Nudged (the fixed "build it now" message was sent)', rows.filter((r) => r.nudged).map((r) => r.key));
  list('Turns stopped at the time limit', rows.filter((r) => r.timedOutTurns?.length).map((r) => `${r.key}: turn(s) ${r.timedOutTurns.join(', ')}`));
  list('The examiner could not start the app', rows.filter((r) => r.appStarted === false).map((r) => `${r.key}${r.startNote ? `: ${r.startNote}` : ''}`));
  list('Fixture tests not run: the dependencies could not be installed', rows.filter((r) => r.depsMissing).map((r) => `${r.key}${r.depsError ? `: ${r.depsError}` : ''}`));
  list('Fixture tests stopped at the time limit (the passes counted until then)', rows.filter((r) => r.fixtureTests?.timedOut).map((r) => r.key));
  list('Code measures failed', rows.filter((r) => r.measureError).map((r) => `${r.key}: ${r.measureError}`));
  list('Items the examiner could not check', rows.filter((r) => r.notCheckable?.length).map((r) => `${r.key}: ${r.notCheckable.join(', ')}`));
  list('Not scored yet', rows.filter((r) => r.pending?.length).map((r) => `${r.key}: ${r.pending.join(', ')}`));
  out.push('Each run\'s transcripts, simulator notes, snapshots, examination and judge files are in its `dir` (workflow runs file).');
  return out.join('\n');
}
