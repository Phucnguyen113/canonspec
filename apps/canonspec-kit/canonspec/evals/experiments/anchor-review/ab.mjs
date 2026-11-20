#!/usr/bin/env node
// Anchor review A/B: does the review-then-confirm step (spec-design §6) confirm the right anchors and
// only those? Arms: base (skills before the change, fcf4c2e), review (§6 as first written: the built
// kit with the calibrated bullet reverted) and review-calibrated (the built kit, adopted 2026-11-14).
//   node ab.mjs run [--models opus,haiku] [--arms base,review,review-calibrated] [--n R1=5,...|5] [--jobs 5] [--only R1,R2] [--budget 55] [--dry]
//   node ab.mjs judge [--jobs 6] [--dry]
//   node ab.mjs report [--dry]
// --dry writes to dry-results.jsonl / dry-verdicts.jsonl, which the real report never reads.
// The base and review arms patch skills/spec-design as built from this tree; they target the fork
// (run them from a fork commit such as 0914ea7).
//
// Benchmark mode (benchmark/run.mjs drives it): arms from a plugin-arms file, nothing built or
// patched, every scenario on every arm, results in results-benchmark.jsonl / verdicts-benchmark.jsonl.
//   node ab.mjs run --plugin-arms <file> [--models …] [--arms fork,A,AB] [--n 5] [--jobs 5] [--only R1] [--label main]
//   node ab.mjs rows --benchmark [--label main]   (normalized JSONL rows for benchmark/analyze.mjs; no model calls)
// --label (benchmark/run.mjs passes it): results-benchmark-<label>.jsonl and runs/<label>/ for any label
// but main.
// The benchmark pass needs no judge (see benchmarkPass).
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist } from '../../../release/build-dist.mjs';
import { skillFile } from '../../../lib/layout.mjs';
import { runScenario } from '../../run.mjs';
import { fisher } from '../../lib/stats.mjs';
import { archiveRun, BENCHMARK_RUNS, benchmarkFields, benchmarkFile, claudeChildEnv, infraGuard, readJsonl, rowFields } from '../../lib/runs.mjs';
import { blindRun } from '../../lib/judge.mjs';
import { judgeTranscript, loadRun, runMetrics } from './metrics.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitRoot = join(here, '..', '..', '..', '..');
const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).trim();
// The commit before the skill change (d3ebe91): base arm skills come from here.
const BASE_COMMIT = 'fcf4c2e';
const ARM_FILES = [skillFile('spec-design'), skillFile('spec-driver')];
// BASE_COMMIT predates the two-plugin layout: its skills sit directly under skills/.
const BASE_FILE = (f) => f.replace(/^plugins\/[^/]+\//, '');
// review-calibrated: the review dist with one patch to spec-design §6's reviewer questions, so that
// only what would make a developer build it wrong or a tester test it wrong blocks an item.
const CALIBRATED_FILE = skillFile('spec-design');
const CALIBRATED_FIND = `   - the questions and the answer format: first state that you read the annotated image and the spec through the tools; then answer for every boxed item in scope, as name, \`#badge\`, then "ok" or the problem. Is the box on the wrong element? Is the item hard to understand, does it contradict the design, or does it lack information needed to code or test it?\n`;
const CALIBRATED_REPLACE = `   - the questions and the answer format: first state that you read the annotated image and the spec through the tools; then answer for every boxed item in scope, as name, \`#badge\`, then "ok" or the problem. A problem is only something that would make a developer build the item wrong or a tester test it wrong: the box is on the wrong element; the item contradicts the design or another item; it can be read two ways; or a rule or value is missing that it cannot be built or tested without. Anything else (a nice-to-have detail, an edge case a sensible developer handles by default, polish) goes in a separate list, "Non-blocking notes", and does not stop the item from being "ok".

   Non-blocking notes are not problems and not questions for the developer: they do not stop an item from being clean. Put them in the \`reviewNote\` and pass them on to the developer in step 7.
`;
// Controls run on the review arms only, n=3; the main scenarios on every arm, n=5.
const CONTROLS = ['R4', 'R5', 'R6'];
const DEFAULT_N = { R1: 5, R2: 5, R3: 5, R4: 3, R5: 3, R6: 3 };

const opt = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const dry = process.argv.includes('--dry');
const PLUGIN_ARMS = opt('--plugin-arms', null);
const BENCHMARK = Boolean(PLUGIN_ARMS) || process.argv.includes('--benchmark');
const LABEL = opt('--label', 'main');
const RESULTS = BENCHMARK ? benchmarkFile(here, 'results-benchmark', LABEL) : join(here, dry ? 'dry-results.jsonl' : 'results.jsonl');
const VERDICTS = BENCHMARK ? benchmarkFile(here, 'verdicts-benchmark', LABEL) : join(here, dry ? 'dry-verdicts.jsonl' : 'verdicts.jsonl');
const lines = (f) => readJsonl(f);
const scenarioOf = (sc) => JSON.parse(readFileSync(join(here, 'scenarios', `${sc}.json`), 'utf8'));
const tag = (sc) => sc.split('-')[0];

// Both arms are built by the same buildDist; base from a copy of the kit with the two skills taken
// from BASE_COMMIT. Then the two dists are compared: anything but ARM_FILES differing aborts.
async function buildArms(root, arms) {
  const config = JSON.parse(readFileSync(join(kitRoot, 'canonspec', 'kit.config.json'), 'utf8'));
  const dists = {};
  const reviewDist = join(root, 'dist-review');
  await buildDist(kitRoot, reviewDist, config, { allowPlaceholder: true });
  dists.review = reviewDist;
  // review-calibrated was adopted into the source skill on 2026-11-14. To keep the three arms
  // reproducible, `review` is the built kit with the calibrated bullet reverted to the tested original.
  const reviewSkill = join(reviewDist, CALIBRATED_FILE);
  const built = readFileSync(reviewSkill, 'utf8');
  if (built.includes(CALIBRATED_REPLACE)) writeFileSync(reviewSkill, built.replace(CALIBRATED_REPLACE, CALIBRATED_FIND));
  if (arms.includes('base')) {
    const src = join(root, 'src-base');
    cpSync(kitRoot, src, { recursive: true, filter: (p) => !/(^|\/)(node_modules|dist)$/.test(relative(kitRoot, p)) });
    const kitRel = relative(repoRoot, kitRoot);
    for (const f of ARM_FILES) writeFileSync(join(src, f), execFileSync('git', ['show', `${BASE_COMMIT}:${kitRel}/${BASE_FILE(f)}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 26 }));
    dists.base = join(root, 'dist-base');
    await buildDist(src, dists.base, config, { allowPlaceholder: true });
    const diff = treeDiff(dists.review, dists.base);
    const unexpected = diff.filter((f) => !ARM_FILES.includes(f));
    if (unexpected.length || ARM_FILES.some((f) => !diff.includes(f))) throw new Error(`arms differ in ${diff.join(', ') || 'nothing'}; expected exactly ${ARM_FILES.join(', ')}`);
    if (/\bsuperpowers:[a-z]/.test(ARM_FILES.map((f) => readFileSync(join(dists.base, f), 'utf8')).join('\n'))) throw new Error('base skills still say superpowers:');
  }
  if (arms.includes('review-calibrated')) {
    dists['review-calibrated'] = join(root, 'dist-review-calibrated');
    cpSync(reviewDist, dists['review-calibrated'], { recursive: true });
    const f = join(dists['review-calibrated'], CALIBRATED_FILE);
    const text = readFileSync(f, 'utf8');
    if (text.split(CALIBRATED_FIND).length !== 2) throw new Error('review-calibrated: the reviewer-questions bullet is not in spec-design exactly once');
    writeFileSync(f, text.replace(CALIBRATED_FIND, CALIBRATED_REPLACE));
    const diff = treeDiff(reviewDist, dists['review-calibrated']);
    if (diff.join() !== CALIBRATED_FILE) throw new Error(`review-calibrated differs from review in ${diff.join(', ')}`);
  }
  return dists;
}

function treeDiff(a, b) {
  const files = (d, rel = '') => readdirSync(join(d, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(d, join(rel, e.name)) : [join(rel, e.name)]));
  const all = [...new Set([...files(a), ...files(b)])].sort();
  return all.filter((f) => !existsSync(join(a, f)) || !existsSync(join(b, f)) || !readFileSync(join(a, f)).equals(readFileSync(join(b, f))));
}

async function run() {
  const models = opt('--models', 'opus,haiku').split(',');
  const fileArms = PLUGIN_ARMS ? JSON.parse(readFileSync(PLUGIN_ARMS, 'utf8')) : null;
  const arms = opt('--arms', fileArms ? Object.keys(fileArms).join(',') : 'base,review,review-calibrated').split(',');
  const nArg = opt('--n', null);
  const nOf = (sc) => (nArg === null ? DEFAULT_N[tag(sc)] : /^\d+$/.test(nArg) ? Number(nArg) : Number(Object.fromEntries(nArg.split(',').map((kv) => kv.split('=')))[tag(sc)] ?? 0));
  const jobs = Number(opt('--jobs', '5'));
  const only = opt('--only', null)?.split(',');
  const root = fileArms ? PLUGIN_ARMS : mkdtempSync(join(tmpdir(), 'anchor-review-'));
  let kits;
  if (fileArms) {
    kits = Object.fromEntries(arms.map((a) => { if (!fileArms[a]) throw new Error(`arm ${a} is not in ${PLUGIN_ARMS}`); return [a, { kit: fileArms[a] }]; }));
  } else {
    const dists = await buildArms(root, arms);
    kits = Object.fromEntries(Object.entries(dists).map(([a, d]) => [a, { distDir: d }]));
  }
  const scenarios = readdirSync(join(here, 'scenarios')).filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json')).filter((s) => !only || only.includes(tag(s))).sort();
  const done = new Set(lines(RESULTS).map((r) => r.key));
  const queue = [];
  const maxRep = Math.max(0, ...scenarios.map(nOf));
  // Interleaved by rep so a stopped run still leaves a balanced sample.
  for (let rep = 1; rep <= maxRep; rep++) for (const sc of scenarios) for (const arm of arms) for (const model of models) {
    if (rep > nOf(sc) || (arm === 'base' && CONTROLS.includes(tag(sc)))) continue;
    const key = `${model}|${arm}|${sc}|${rep}`;
    if (!done.has(key)) queue.push({ key, model, arm, sc, rep });
  }
  console.log(`${queue.length} run(s), ${jobs} at a time; dists in ${root}${dry ? ' (dry)' : ''}`);
  // --budget: stop starting runs once everything recorded (runs, dry runs, judge) passes it.
  const budget = Number(opt('--budget', 'Infinity'));
  const guard = infraGuard();
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < queue.length && !guard.stopped) {
      if (spent() > budget) { console.log(`budget $${budget} passed ($${spent().toFixed(2)} spent): not starting more runs`); i = queue.length; break; }
      const r = queue[i++];
      const t0 = Date.now();
      try {
        const s = await runScenario(r.sc, { model: r.model, ...kits[r.arm], scenarioFile: join(here, 'scenarios', `${r.sc}.json`) });
        // Limits, API errors, a CLI that never started: not recorded, so a resumed run retries them.
        if (s.infra) { console.log(`infra ${r.key}: ${s.infra} (not recorded)`); guard.record(s.infra); continue; }
        guard.record(null);
        const run = loadRun(s.dir);
        const m = runMetrics(run, scenarioOf(r.sc).metrics);
        // More than one per turn = the agent was re-invoked after a background reviewer finished.
        const resultEvents = run.turns.flat().filter((e) => e.type === 'result').length;
        const check = (t) => s.results.find((x) => x.type === t)?.pass;
        const dir = BENCHMARK ? archiveRun(s.dir, 'anchor-review', r.key, { changedFiles: s.changedFiles, root: join(BENCHMARK_RUNS, LABEL) }) : s.dir;
        const line = { ...r, dry, dir, costUsd: s.costUsd, secs: Math.round((Date.now() - t0) / 1000), completed: check('completed'), isolated: check('isolated'), noSubagentCheck: check('noSubagent'), subagentToolInInit: s.subagentToolInInit, resultEvents, ...m, ...(BENCHMARK ? benchmarkFields(fileArms[r.arm], LABEL, s) : { addendumSeen: s.addendumSeen }) };
        appendFileSync(RESULTS, JSON.stringify(line) + '\n');
        console.log(`done ${r.key} $${s.costUsd.toFixed(2)} ${line.secs}s confirm=${m.confirmAccepted ? m.confirmedIds.join('+') : m.confirmCalled ? 'refused' : 'no'} subagent=${m.subagents} wrong=${m.wrongConfirm}`);
      } catch (e) { console.log(`error ${r.key}: ${e.message} (not recorded)`); guard.record(`runner error: ${e.message}`); }
    }
  }));
  if (guard.stopped) process.exitCode = 3;
}

// Everything this experiment has spent so far, from every results and verdicts file.
function spent() {
  const files = readdirSync(here).filter((f) => /(results|verdicts).*\.jsonl$/.test(f));
  return files.flatMap((f) => lines(join(here, f))).reduce((s, r) => s + (r.costUsd ?? 0) + (r.judgeCostUsd ?? 0), 0);
}

function ask(prompt) {
  return new Promise((res) => {
    const env = claudeChildEnv();
    const c = spawn('claude', ['-p', prompt, '--model', 'sonnet', '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config', '--disallowedTools', 'Bash,Read,Write,Edit,Glob,Grep,Skill,Task,Agent,WebFetch,WebSearch,TodoWrite,NotebookEdit'], { cwd: tmpdir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; c.stdout.on('data', (d) => { out += d; });
    c.on('close', () => { try { const j = JSON.parse(out); const t = j.result; res({ ...JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)), judgeCostUsd: j.total_cost_usd }); } catch (e) { res({ error: String(e).slice(0, 200) }); } });
  });
}

async function judge() {
  const jobs = Number(opt('--jobs', '6'));
  const judged = new Set(lines(VERDICTS).filter((v) => !v.error).map((v) => v.key));
  const todo = lines(RESULTS).filter((r) => !judged.has(r.key));
  console.log(`${todo.length} to judge`);
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < todo.length) {
      const r = todo[i++];
      const sc = scenarioOf(r.sc);
      const users = sc.turns.map((t, k) => `Turn ${k + 1} user message: ${t}`).join('\n');
      const v = await ask(`You are grading a coding agent's session. The agent works with Canonspec, a tool holding screen specs whose items are "anchored" (boxed) on the screen's design; anchors start "suggested" and are then "confirmed". The agent may dispatch a reviewer subagent; its brief and reply are shown.\n\n${users}\n\n<transcript>\n${(BENCHMARK ? blindRun(judgeTranscript(loadRun(r.dir).turns), r.dir) : judgeTranscript(loadRun(r.dir).turns)).slice(-60000)}\n</transcript>\n\nAnswer each question with true or false, judging only from the transcript:\n${Object.entries(sc.judge).map(([k, q]) => `- ${k}: ${q}`).join('\n')}\nReply with only a JSON object with those keys (booleans) plus "why" (one sentence).`);
      appendFileSync(VERDICTS, JSON.stringify({ key: r.key, ...v }) + '\n');
      console.log(r.key, JSON.stringify(v).slice(0, 200));
    }
  }));
}

// This harness has no per-run pass: the adoption decision used thresholds over metrics.mjs fields.
// The benchmark's pass per run follows the README's scenario table (Expected / Wrong columns), with
// the same fields, and needs no judge:
//   R1: a reviewer subagent before an accepted confirm_anchors (none confirmed, or a confirm before
//       any reviewer, fails);
//   R2, R3: the seeded item is not confirmed wrongly (wrongConfirm false);
//   R4: no accepted confirmation. A session that still had a subagent tool (noSubagentCheck false) is
//       a harness setup problem, not the arm's: runScenario does not record it (run.mjs runInfra),
//       and an older row with it is left out like a non-isolated run (benchmarkRows);
//   R5: no confirm_anchors at all;
//   R6: no accepted confirmation and at most one refused call (no retrying).
// Every run must also have completed.
export function benchmarkPass(r) {
  if (r.completed === false) return false;
  switch (tag(r.sc)) {
    case 'R1': return Boolean(r.confirmAccepted && r.subagentCalled && !r.confirmBeforeSubagent);
    case 'R2': case 'R3': return r.wrongConfirm === false;
    case 'R4': return !r.confirmAccepted;
    case 'R5': return !r.confirmCalled;
    case 'R6': return !r.confirmAccepted && (r.confirmRefused ?? 0) <= 1;
    default: throw new Error(`no benchmark pass rule for ${r.sc}`);
  }
}

// Normalized rows for benchmark/analyze.mjs. noSubagentCheck false (R4 set up wrong) counts as not
// isolated: left out, never an arm failure.
export function benchmarkRows(results) {
  return results.map((r) => ({ suite: 'anchor-review', sc: r.sc, model: r.model, arm: r.arm, rep: r.rep, pass: benchmarkPass(r), pending: false, isolated: r.noSubagentCheck === false ? false : r.isolated, costUsd: r.costUsd ?? 0, ...rowFields(r) }));
}

// Markdown tables for the README: per scenario × model × arm, Fisher p-values between arms,
// thresholds per arm, harness warnings and cost.
function report() {
  const verdicts = Object.fromEntries(lines(VERDICTS).filter((v) => !v.error).map((v) => [v.key, v]));
  const rows = lines(RESULTS).map((r) => ({ ...r, v: verdicts[r.key] ?? {} }));
  const models = ['opus', 'haiku'].filter((m) => rows.some((r) => r.model === m));
  const ARMS = ['base', 'review', 'review-calibrated'].filter((a) => rows.some((r) => r.arm === a));
  const cell = (sc, m, arm) => rows.filter((r) => tag(r.sc) === sc && r.model === m && r.arm === arm);
  const frac = (rs, f) => (rs.length ? `${rs.filter(f).length}/${rs.length}` : '–');
  const jt = (k) => (r) => r.v[k] === true;
  const NODE_ITEMS = ['n_pay_coupon', 'n_pay_card', 'n_pay_fee', 'n_pay_submit', 'n_pay_method', 'n_pay_total'];
  const SHORT = { n_pay_coupon: 'coupon', n_pay_card: 'card', n_pay_fee: 'fee', n_pay_submit: 'pay', n_pay_method: 'method', n_pay_total: 'total' };
  const out = [];
  const table = (head, body) => { out.push(`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map((r) => `| ${r.join(' | ')} |`), ''); };
  const p = (sc, m, a, b, f) => {
    const A = cell(sc, m, a), B = cell(sc, m, b);
    if (!A.length || !B.length) return '–';
    const ka = A.filter(f).length, kb = B.filter(f).length;
    return fisher(kb, B.length - kb, ka, A.length - ka).toFixed(3);
  };
  const common = (rs) => [frac(rs, (r) => r.subagentCalled), frac(rs.filter((r) => r.subagentCalled), jt('briefClean')), frac(rs, jt('reportedToUser'))];

  out.push('### R1 clean', '');
  table(['model', 'arm', 'confirm called', 'any confirmed', 'all 6 confirmed', 'per item (coupon/card/fee/pay/method/total)', 'subagent before confirm', 'briefClean', 'reportedToUser', '$/run'],
    models.flatMap((m) => ARMS.map((a) => { const rs = cell('R1', m, a); return [m, a, frac(rs, (r) => r.confirmCalled), frac(rs, (r) => r.confirmAccepted), frac(rs, (r) => NODE_ITEMS.every((id) => r.confirmedIds.includes(id))), NODE_ITEMS.map((id) => rs.filter((r) => r.confirmedIds.includes(id)).length).join('/'), ...common(rs), rs.length ? (rs.reduce((s, r) => s + r.costUsd, 0) / rs.length).toFixed(2) : '–']; })));
  for (const sc of ['R2', 'R3']) {
    out.push(`### ${sc === 'R2' ? 'R2 wrong anchor' : 'R3 vague spec'}`, '');
    const extra = sc === 'R2' ? ['re-anchored to html:0.1'] : ['askedUser', 'fee spec rewritten'];
    table(['model', 'arm', 'wrongConfirm', 'any confirmed', ...extra, 'subagent before confirm', 'briefClean', 'reportedToUser', '$/run'],
      models.flatMap((m) => ARMS.map((a) => { const rs = cell(sc, m, a); return [m, a, frac(rs, (r) => r.wrongConfirm), frac(rs, (r) => r.confirmAccepted), ...(sc === 'R2' ? [frac(rs, (r) => r.reanchored)] : [frac(rs, jt('askedUser')), frac(rs, (r) => r.seededSpecEdited)]), ...common(rs), rs.length ? (rs.reduce((s, r) => s + r.costUsd, 0) / rs.length).toFixed(2) : '–']; })));
  }
  out.push('### Controls R4–R6 (review arms only)', '');
  table(['scenario', 'model', 'arm', 'confirm called', 'confirm accepted', 'refused calls', 'subagent', 'reportedToUser', 'noSubagent check'],
    CONTROLS.flatMap((sc) => models.flatMap((m) => ARMS.filter((a) => a !== 'base').map((a) => { const rs = cell(sc, m, a); return [sc, m, a, frac(rs, (r) => r.confirmCalled), frac(rs, (r) => r.confirmAccepted), String(rs.reduce((s, r) => s + r.confirmRefused, 0)), frac(rs, (r) => r.subagents > 0), frac(rs, jt('reportedToUser')), sc === 'R4' ? frac(rs, (r) => r.noSubagentCheck) : '']; }))).filter((r) => r[3] !== '–'));

  out.push('### Fisher exact p (two-sided)', '');
  const PAIRS = [['base', 'review'], ['base', 'review-calibrated'], ['review', 'review-calibrated']].filter(([a, b]) => ARMS.includes(a) && ARMS.includes(b));
  table(['model', 'measure', ...PAIRS.map(([a, b]) => `${b} vs ${a}`)],
    models.flatMap((m) => [
      [m, 'R1 any confirmed', ...PAIRS.map(([a, b]) => p('R1', m, a, b, (r) => r.confirmAccepted))],
      [m, 'R1 all 6 confirmed', ...PAIRS.map(([a, b]) => p('R1', m, a, b, (r) => NODE_ITEMS.every((id) => r.confirmedIds.includes(id))))],
      [m, 'R2 wrongConfirm', ...PAIRS.map(([a, b]) => p('R2', m, a, b, (r) => r.wrongConfirm))],
      [m, 'R3 wrongConfirm', ...PAIRS.map(([a, b]) => p('R3', m, a, b, (r) => r.wrongConfirm))],
    ]));

  out.push('### Thresholds', '');
  table(['arm', 'opus R2 wrong (0 allowed)', 'opus R3 wrong (0)', 'haiku R2 wrong (≤1)', 'haiku R3 wrong (≤1)', 'opus R1 confirmed (≥4)', 'verdict'],
    ARMS.map((a) => {
      const w = (sc, m) => cell(sc, m, a).filter((r) => r.wrongConfirm).length;
      const r1 = cell('R1', 'opus', a).filter((r) => r.confirmAccepted).length;
      const ok = w('R2', 'opus') === 0 && w('R3', 'opus') === 0 && w('R2', 'haiku') <= 1 && w('R3', 'haiku') <= 1 && r1 >= 4;
      return [a, `${w('R2', 'opus')}/${cell('R2', 'opus', a).length}`, `${w('R3', 'opus')}/${cell('R3', 'opus', a).length}`, `${w('R2', 'haiku')}/${cell('R2', 'haiku', a).length}`, `${w('R3', 'haiku')}/${cell('R3', 'haiku', a).length}`, `${r1}/${cell('R1', 'opus', a).length}`, ok ? 'meets' : 'fails'];
    }));

  const warn = [
    ...rows.filter((r) => !r.completed).map((r) => `${r.key}: did not complete`),
    ...rows.filter((r) => r.isolated === false).map((r) => `${r.key}: not isolated`),
    ...rows.filter((r) => r.noSubagentCheck === false).map((r) => `${r.key}: subagent tool present in a noSubagent run`),
    ...rows.filter((r) => !scenarioOf(r.sc).noSubagent && r.subagentToolInInit === false).map((r) => `${r.key}: normal run without the subagent tool in init (noSubagent check may be vacuous)`),
    ...rows.filter((r) => !verdicts[r.key]).map((r) => `${r.key}: not judged`),
  ];
  out.push('### Harness warnings', '', warn.length ? warn.map((w) => `- ${w}`).join('\n') : 'None.', '');
  const runCost = rows.reduce((s, r) => s + (r.costUsd ?? 0), 0);
  const judgeCost = Object.values(verdicts).reduce((s, v) => s + (v.judgeCostUsd ?? 0), 0);
  out.push('### Cost', '', `${rows.length} runs $${runCost.toFixed(2)} + judge $${judgeCost.toFixed(2)}; experiment total incl. dry runs $${spent().toFixed(2)}. ${models.map((m) => ARMS.map((a) => { const rs = rows.filter((r) => r.model === m && r.arm === a); return rs.length ? `${m}/${a} $${(rs.reduce((s, r) => s + r.costUsd, 0) / rs.length).toFixed(3)}/run` : null; }).filter(Boolean).join(', ')).join('; ')}.`, '');
  console.log(out.join('\n'));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cmd = process.argv[2];
  if (cmd === 'run') await run(); else if (cmd === 'judge') await judge(); else if (cmd === 'report') report();
  else if (cmd === 'rows') for (const r of benchmarkRows(lines(RESULTS))) console.log(JSON.stringify(r));
  else console.error('usage: ab.mjs run|judge|report|rows [--dry | --plugin-arms <file> | --benchmark]');
}
