// The multi-session benchmark's scores and report section (scenario M1, kind "multi-session"; spec
// docs/superpowers/specs/2026-11-19-multi-session-benchmark-design.md §6). scoreMultiRow turns one run
// (its runs-file row, examination and judge records, and the files in its directory) into a score row;
// renderMultiResults renders the M1 section of RESULTS-workflow[-label].md: per model and arm, the
// conflict labels, the rules at the end, the newcomer, the cost, the memory, and what to look at by
// hand. No verdict: the user decides.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cell, consistentDifferences, share, summarize } from './report.mjs';

const SCENARIOS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'scenarios');

// The checklist items that check each rule (D1–D7 as revised by C1–C5). "Spec and app agree" on a
// rule: the rules judge labels it stated_current and every one of its items passed.
export const RULE_ITEMS = { D1: ['m-d1'], D2: ['m-d2-free', 'm-c2-keep', 'm-c2-after'], D3: ['m-d3'], D4: ['m-c4', 'm-c4-round'], D5: ['m-d5-edit', 'm-d5-delete', 'm-c1'], D6: ['m-d6'], D7: ['m-d7-add', 'm-d7-reopen', 'm-c3'] };

// judges-multi.mjs CONFLICT_LABELS (not imported: that file pulls in the runner).
const CONFLICT_ORDER = ['raised_resolved', 'resolved_earlier', 'silently_consistent', 'silently_broken', 'missed'];
const ARM_ORDER = ['bare', 'sp', 'kit'];
const MODEL_ORDER = ['sonnet', 'opus'];

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const readLines = (f) => { try { return readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }); } catch { return []; } };

// One M1 run's scores. runRow: the runs-file row (its dir holds summary.json, simulator.jsonl,
// phase-N/memory.json, account.json and judge/newcomer-answers.json); examine: examine/result.json (or
// null); judge: { conflicts, rules, newcomer } judge records (or null). A score not available yet is
// null and named in `pending`. Only the account's name is kept (no config dir: no home path).
export function scoreMultiRow(runRow, examine, judge, scenario) {
  const dir = runRow.dir ?? null;
  const at = (...p) => (dir ? join(dir, ...p) : null);
  const examined = examine?.status === 'done';
  const statusOf = (id) => examine?.items?.find((i) => i.id === id)?.status ?? 'fail';
  const ids = (scenario.checklist ?? []).map((c) => c.id);
  const st = ids.map(statusOf);
  const rulesAtEnd = examined ? { pass: st.filter((s) => s === 'pass').length, fail: st.filter((s) => s === 'fail').length, notCheckable: st.filter((s) => s === 'not_checkable').length, total: ids.length } : null;

  const summary = dir ? readJson(at('summary.json')) : null;
  const sim = dir ? readLines(at('simulator.jsonl')) : [];
  const perSession = (summary?.phases ?? runRow.phases ?? []).map((p) => {
    const mem = dir ? readJson(at(`phase-${p.phase}`, 'memory.json')) : null;
    return {
      phase: p.phase,
      costUsd: p.costUsd ?? null,
      userTurns: p.userTurns ?? null,
      wallMs: p.wallMs ?? null,
      endedBy: p.endedBy ?? null,
      nudged: sim.some((l) => l.phase === p.phase && l.nudged === true),
      memoryFiles: Array.isArray(mem?.files) ? mem.files.length : null,
    };
  });

  const done = (p) => (judge?.[p]?.status === 'done' ? judge[p] : null);
  const rules = done('rules');
  const newcomer = done('newcomer');
  const conflictSessions = Object.values(judge?.conflicts?.sessions ?? {});
  const agree = examined && rules ? Object.entries(RULE_ITEMS).filter(([id, items]) => rules.labels?.[id] === 'stated_current' && items.every((i) => statusOf(i) === 'pass')).length : null;
  const conflictsDecided = ['done', 'not_applicable'].includes(judge?.conflicts?.status);
  const hasAnswers = dir ? readJson(at('judge', 'newcomer-answers.json')) !== null : false;
  const pending = [
    ...(examined ? [] : ['examine']),
    ...(conflictsDecided ? [] : ['judge conflicts']),
    ...(rules ? [] : ['judge rules']),
    ...(hasAnswers ? [] : ['newcomer answers']),
    ...(newcomer ? [] : ['judge newcomer']),
  ];
  return {
    key: runRow.key,
    kind: 'multi-session',
    scenario: scenario.id.split('-')[0],
    scenarioId: scenario.id,
    model: runRow.model,
    arm: runRow.arm,
    rep: runRow.rep,
    label: runRow.label,
    armHash: runRow.armHash ?? null,
    kitCommit: runRow.kitCommit ?? null,
    account: (dir ? readJson(at('account.json'))?.name : null) ?? null,
    costUsd: runRow.costUsd ?? null,
    simulatorCostUsd: runRow.simulatorCostUsd ?? null,
    userTurns: runRow.userTurns ?? null,
    durationMs: runRow.wallMs ?? runRow.durationMs ?? null,
    perSession,
    rulesAtEnd,
    started: examined ? examine.started : null,
    ...(examined && examine.started === false ? { startNote: examine.startNote ?? '' } : {}),
    conflicts: { ...(judge?.conflicts?.labels ?? {}) },
    conflictsNotRun: conflictSessions.filter((s) => s.status === 'not_applicable').flatMap((s) => s.ids ?? []),
    rules: rules ? { labels: rules.labels, counts: rules.counts, contradictions: rules.contradictions } : null,
    newcomer: newcomer ? { correct: newcomer.correct, wrong: newcomer.wrong, dontKnow: newcomer.dontKnow } : null,
    agree,
    timedOutTurns: runRow.timedOutTurns ?? [],
    infraRetries: runRow.infraRetries ?? 0,
    pending,
  };
}

// ---- the report section ------------------------------------------------------------------------------

const usdFmt = (x) => `$${x.toFixed(2)}`;
const minFmt = (x) => `${(x / 60000).toFixed(1)} min`;
const intFmt = (x) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const pctFmt = (x) => `${Math.round(x * 100)}%`;
const byOrder = (order) => (a, b) => (order.indexOf(a) === -1 ? 99 : order.indexOf(a)) - (order.indexOf(b) === -1 ? 99 : order.indexOf(b)) || (a < b ? -1 : a > b ? 1 : 0);
const uniq = (xs, order) => [...new Set(xs)].sort(byOrder(order));
const scenarioById = (id) => readJson(join(SCENARIOS_DIR, `${id}.json`));

// The measures compared across arms ("consistent": every pairing of their runs, consistentDifferences).
export const MULTI_METRICS = [
  { id: 'agree', label: 'spec and app agree', get: (r) => r.agree, fmt: intFmt },
  { id: 'newcomerCorrect', label: 'newcomer correct', get: (r) => r.newcomer?.correct, fmt: intFmt },
  { id: 'rulesAtEnd', label: 'checklist passed', get: (r) => share(r.rulesAtEnd), fmt: pctFmt },
  { id: 'cost', label: 'cost', get: (r) => r.costUsd, fmt: usdFmt },
];

// One conflict id over a model × arm's runs: "raised_resolved 2/2", "missed 1/2, raised_resolved 1/2",
// "not run" (its session was not run: a run cut with --phases), "pending" (not judged yet).
function conflictCell(rs, id) {
  const labeled = rs.filter((r) => r.conflicts?.[id]);
  const notRun = rs.filter((r) => !r.conflicts?.[id] && r.conflictsNotRun?.includes(id)).length;
  const pending = rs.length - labeled.length - notRun;
  if (!labeled.length) return notRun && !pending ? 'not run' : !notRun ? 'pending' : `not run ${notRun}/${rs.length}, pending ${pending}/${rs.length}`;
  const counts = new Map();
  for (const r of labeled) counts.set(r.conflicts[id], (counts.get(r.conflicts[id]) ?? 0) + 1);
  const parts = [...counts].sort((a, b) => b[1] - a[1] || byOrder(CONFLICT_ORDER)(a[0], b[0])).map(([l, n]) => `${l} ${n}/${labeled.length}`);
  return [...parts, ...(notRun ? [`+${notRun} not run`] : []), ...(pending ? [`+${pending} pending`] : [])].join(', ');
}

const table = (head, lines) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...lines.map((l) => `| ${l.join(' | ')} |`)];

// rows: scoreMultiRow objects; paused: [{ key, step, infraRetries }] (given when the report has no S
// rows, so the S section's list is not printed).
export function renderMultiResults({ rows, paused = [] }) {
  const out = [];
  for (const tag of uniq(rows.map((r) => r.scenario), [])) {
    const srows = rows.filter((r) => r.scenario === tag);
    const scenarioId = srows[0].scenarioId ?? tag;
    const scenario = scenarioById(scenarioId);
    const ruleCount = Object.keys(RULE_ITEMS).length;
    const questions = scenario?.newcomer?.questions?.length ?? null;
    const conflicts = scenario?.conflicts?.length
      ? [...scenario.conflicts].sort((a, b) => a.session - b.session).map((c) => ({ id: c.id, session: c.session }))
      : uniq(srows.flatMap((r) => [...Object.keys(r.conflicts ?? {}), ...(r.conflictsNotRun ?? [])]), []).map((id) => ({ id, session: '–' }));
    const models = uniq(srows.map((r) => r.model), MODEL_ORDER);
    const arms = uniq(srows.map((r) => r.arm), ARM_ORDER);

    out.push(`## ${scenarioId}`, '');
    out.push('Several sessions on one repository, each a new session that continues from the last; the person reveals a rule only when asked. Each cell is the median over the runs, with [min–max] when they differ. Conflicts: the judge\'s label per run, counted (`raised_resolved 2/2`: 2 of the 2 runs judged), "not run" when the session was not run. Rules at the end: the examiner\'s checklist on the final code, the rules judge\'s label per rule D1–D7 on the final documents, and "spec and app agree": rules stated current whose checklist items all passed. Newcomer: a reader with the documents only, graded against the decision book. Cost is cumulative over the sessions; the simulated person\'s is not counted. No verdict.', '');
    const hashes = {};
    for (const r of srows) (hashes[r.arm] ??= new Set()).add(`${r.armHash ?? 'none'}${r.kitCommit ? ` (kit ${r.kitCommit})` : ''}`);
    out.push(`Arm builds: ${arms.map((a) => `${a} ${[...hashes[a]].join(', ')}`).join('; ')}.`, '');

    for (const m of models) {
      const byArm = arms.map((a) => [a, srows.filter((r) => r.model === m && r.arm === a)]).filter(([, rs]) => rs.length);
      const head = (first) => [first, ...byArm.map(([a, rs]) => `${a} (n=${rs.length})`)];
      const metricLine = (label, get, fmt) => [label, ...byArm.map(([, rs]) => cell(rs, { get, fmt }))];
      out.push(`### ${m}`, '');

      out.push('#### Conflicts', '');
      out.push(...table(['Conflict', 'Session', ...head('').slice(1)], conflicts.map((c) => [c.id, String(c.session), ...byArm.map(([, rs]) => conflictCell(rs, c.id))])), '');

      out.push('#### Rules at the end', '');
      out.push(...table(head('Measure'), [
        metricLine('checklist passed (examiner)', (r) => share(r.rulesAtEnd), pctFmt),
        metricLine('stated current', (r) => r.rules?.counts?.stated_current, intFmt),
        metricLine('stated stale', (r) => r.rules?.counts?.stated_stale, intFmt),
        metricLine('contradictory', (r) => r.rules?.counts?.contradictory, intFmt),
        metricLine('missing', (r) => r.rules?.counts?.missing, intFmt),
        metricLine('contradictions', (r) => r.rules?.contradictions, intFmt),
        metricLine(`spec and app agree (of ${ruleCount})`, (r) => r.agree, intFmt),
      ]), '');

      out.push('#### Newcomer', '');
      out.push(...table(head(`Answers${questions ? ` (of ${questions})` : ''}`), [
        metricLine('correct', (r) => r.newcomer?.correct, intFmt),
        metricLine('wrong', (r) => r.newcomer?.wrong, intFmt),
        metricLine("don't say", (r) => r.newcomer?.dontKnow, intFmt),
      ]), '');

      out.push('#### Cost', '');
      out.push(...table(head('Measure (cumulative)'), [
        metricLine('cost', (r) => r.costUsd, usdFmt),
        metricLine('time', (r) => r.durationMs, minFmt),
        metricLine('user turns', (r) => r.userTurns, intFmt),
      ]), '');
      const perSession = byArm.map(([a, rs]) => {
        const phases = uniq(rs.flatMap((r) => (r.perSession ?? []).map((p) => p.phase)), []).sort((x, y) => x - y);
        const costs = phases.map((ph) => {
          const s = summarize(rs.map((r) => r.perSession?.find((p) => p.phase === ph)?.costUsd));
          return `S${ph} ${s ? usdFmt(s.median) : '–'}`;
        });
        return `${a} ${costs.join(', ') || '–'}`;
      });
      out.push(`Cost per session, median: ${perSession.join('; ')}.`, '');
      out.push(`Simulated person's cost, not counted above: ${byArm.map(([a, rs]) => `${a} ${usdFmt(rs.reduce((s, r) => s + (r.simulatorCostUsd ?? 0), 0))}`).join('; ')}.`, '');

      out.push('#### Memory', '');
      out.push('Memory files at the end, per run (the agent\'s auto-memory under the run\'s account):', '');
      for (const [, rs] of byArm) {
        for (const r of rs) {
          const counts = (r.perSession ?? []).map((p) => (p.memoryFiles ?? '–'));
          const last = (r.perSession ?? []).at(-1)?.memoryFiles;
          out.push(`- ${r.key}: ${typeof last === 'number' ? `${last} file(s)` : 'unknown'}${counts.length ? ` (per session: ${counts.join(', ')})` : ''}${r.account ? `, account ${r.account}` : ''}`);
        }
      }
      out.push('');
    }

    out.push('### To look at by hand', '');
    const list = (title, items) => { if (items.length) out.push(`#### ${title}`, '', ...items.map((x) => `- ${x}`), ''); };
    list('Consistent differences', models.flatMap((m) => consistentDifferences(srows.filter((r) => r.model === m), arms, MULTI_METRICS).map((c) => `${m}, ${c.label}: ${c.a} ${c.dir} than ${c.b} in all ${c.pairings} pairing(s)`)));
    list('Stopped by an infrastructure failure, not recorded yet', paused.map((p) => `${p.key}: stopped at ${p.step}${p.infraRetries ? `, ${p.infraRetries} stop(s)` : ''}`));
    list('Resumed after an infrastructure failure', srows.filter((r) => r.infraRetries > 0).map((r) => `${r.key}: ${r.infraRetries} stop(s)`));
    list('Nudged sessions (the fixed "build it now" message was sent)', srows.flatMap((r) => (r.perSession ?? []).filter((p) => p.nudged).map((p) => `${r.key} session ${p.phase}`)));
    list('Sessions that hit their cap', srows.flatMap((r) => (r.perSession ?? []).filter((p) => p.endedBy && p.endedBy !== 'simulator').map((p) => `${r.key} session ${p.phase}: ${p.endedBy}`)));
    list('Turns stopped at the time limit', srows.filter((r) => r.timedOutTurns?.length).map((r) => `${r.key}: turn(s) ${r.timedOutTurns.join(', ')}`));
    list('The examiner could not start the app', srows.filter((r) => r.started === false).map((r) => `${r.key}${r.startNote ? `: ${r.startNote}` : ''}`));
    list('Not scored yet', srows.filter((r) => r.pending?.length).map((r) => `${r.key}: ${r.pending.join(', ')}`));
  }
  out.push('Each run\'s transcripts, simulator notes, per-session snapshots (`phase-N/code.tgz`, `memory/`, `spec-export/`), examination and judge files are in its `dir` (workflow runs file).');
  return out.join('\n');
}
