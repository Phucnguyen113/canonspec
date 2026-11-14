#!/usr/bin/env node
// Anchor review A/B: does the review-then-confirm step (spec-design §6) confirm the right anchors and
// only those? Arms: base (skills before the change, fcf4c2e) and review (the working tree).
//   node ab.mjs run [--models opus,haiku] [--arms base,review] [--n R1=5,...|5] [--jobs 5] [--only R1,R2] [--dry]
//   node ab.mjs judge [--jobs 6] [--dry]
//   node ab.mjs report [--dry]
// --dry writes to dry-results.jsonl / dry-verdicts.jsonl, which the real report never reads.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist } from '../../../release/build-dist.mjs';
import { runScenario } from '../../run.mjs';
import { judgeTranscript, loadRun, runMetrics } from './metrics.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitRoot = join(here, '..', '..', '..', '..');
const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8' }).trim();
// The commit before the skill change (d3ebe91): base arm skills come from here.
const BASE_COMMIT = 'fcf4c2e';
const ARM_FILES = ['skills/spec-design/SKILL.md', 'skills/spec-driver/SKILL.md'];
// review-calibrated: the review dist with one patch to spec-design §6's reviewer questions, so that
// only what would make a developer build it wrong or a tester test it wrong blocks an item.
const CALIBRATED_FILE = 'skills/spec-design/SKILL.md';
const CALIBRATED_FIND = `   - the questions and the answer format: first state that you read the annotated image and the spec through the tools; then answer for every boxed item in scope, as name, \`#badge\`, then "ok" or the problem. Is the box on the wrong element? Is the item hard to understand, does it contradict the design, or does it lack information needed to code or test it?\n`;
const CALIBRATED_REPLACE = `   - the questions and the answer format: first state that you read the annotated image and the spec through the tools; then answer for every boxed item in scope, as name, \`#badge\`, then "ok" or the problem. A problem is only something that would make a developer build the item wrong or a tester test it wrong: the box is on the wrong element; the item contradicts the design or another item; it can be read two ways; or a rule or value is missing that it cannot be built or tested without. Anything else (a nice-to-have detail, an edge case a sensible developer handles by default, polish) goes in a separate list, "Non-blocking notes", and does not stop the item from being "ok".

   Non-blocking notes are not problems and not questions for the developer: they do not stop an item from being clean. Put them in the \`reviewNote\` and pass them on to the developer in step 7.
`;
// Controls run on the review arms only, n=3; the main scenarios on every arm, n=5.
const CONTROLS = ['R4', 'R5', 'R6'];
const DEFAULT_N = { R1: 5, R2: 5, R3: 5, R4: 3, R5: 3, R6: 3 };

const opt = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const dry = process.argv.includes('--dry');
const RESULTS = join(here, dry ? 'dry-results.jsonl' : 'results.jsonl');
const VERDICTS = join(here, dry ? 'dry-verdicts.jsonl' : 'verdicts.jsonl');
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const scenarioOf = (sc) => JSON.parse(readFileSync(join(here, 'scenarios', `${sc}.json`), 'utf8'));
const tag = (sc) => sc.split('-')[0];

// Both arms are built by the same buildDist; base from a copy of the kit with the two skills taken
// from BASE_COMMIT. Then the two dists are compared: anything but ARM_FILES differing aborts.
async function buildArms(root, arms) {
  const config = JSON.parse(readFileSync(join(kitRoot, 'screen-spec', 'kit.config.json'), 'utf8'));
  const dists = {};
  const reviewDist = join(root, 'dist-review');
  await buildDist(kitRoot, reviewDist, config, { allowPlaceholder: true });
  dists.review = reviewDist;
  if (arms.includes('base')) {
    const src = join(root, 'src-base');
    cpSync(kitRoot, src, { recursive: true, filter: (p) => !/(^|\/)(node_modules|dist)$/.test(relative(kitRoot, p)) });
    const kitRel = relative(repoRoot, kitRoot);
    for (const f of ARM_FILES) writeFileSync(join(src, f), execFileSync('git', ['show', `${BASE_COMMIT}:${kitRel}/${f}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 26 }));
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
  const arms = opt('--arms', 'base,review,review-calibrated').split(',');
  const nArg = opt('--n', null);
  const nOf = (sc) => (nArg === null ? DEFAULT_N[tag(sc)] : /^\d+$/.test(nArg) ? Number(nArg) : Number(Object.fromEntries(nArg.split(',').map((kv) => kv.split('=')))[tag(sc)] ?? 0));
  const jobs = Number(opt('--jobs', '5'));
  const only = opt('--only', null)?.split(',');
  const root = mkdtempSync(join(tmpdir(), 'anchor-review-'));
  const dists = await buildArms(root, arms);
  const scenarios = readdirSync(join(here, 'scenarios')).filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json')).filter((s) => !only || only.includes(tag(s))).sort();
  const done = new Set(lines(RESULTS).map((r) => r.key));
  const queue = [];
  // Interleaved by rep so a stopped run still leaves a balanced sample.
  for (let rep = 1; rep <= 5; rep++) for (const sc of scenarios) for (const arm of arms) for (const model of models) {
    if (rep > nOf(sc) || (arm === 'base' && CONTROLS.includes(tag(sc)))) continue;
    const key = `${model}|${arm}|${sc}|${rep}`;
    if (!done.has(key)) queue.push({ key, model, arm, sc, rep });
  }
  console.log(`${queue.length} run(s), ${jobs} at a time; dists in ${root}${dry ? ' (dry)' : ''}`);
  // --budget: stop starting runs once everything recorded (runs, dry runs, judge) passes it.
  const budget = Number(opt('--budget', 'Infinity'));
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < queue.length) {
      if (spent() > budget) { console.log(`budget $${budget} passed ($${spent().toFixed(2)} spent): not starting more runs`); i = queue.length; break; }
      const r = queue[i++];
      const t0 = Date.now();
      try {
        const s = await runScenario(r.sc, { model: r.model, distDir: dists[r.arm], scenarioFile: join(here, 'scenarios', `${r.sc}.json`) });
        const run = loadRun(s.dir);
        const m = runMetrics(run, scenarioOf(r.sc).metrics);
        // More than one per turn = the agent was re-invoked after a background reviewer finished.
        const resultEvents = run.turns.flat().filter((e) => e.type === 'result').length;
        const check = (t) => s.results.find((x) => x.type === t)?.pass;
        const line = { ...r, dry, dir: s.dir, costUsd: s.costUsd, secs: Math.round((Date.now() - t0) / 1000), completed: check('completed'), isolated: check('isolated'), noSubagentCheck: check('noSubagent'), subagentToolInInit: s.subagentToolInInit, resultEvents, ...m };
        appendFileSync(RESULTS, JSON.stringify(line) + '\n');
        console.log(`done ${r.key} $${s.costUsd.toFixed(2)} ${line.secs}s confirm=${m.confirmAccepted ? m.confirmedIds.join('+') : m.confirmCalled ? 'refused' : 'no'} subagent=${m.subagents} wrong=${m.wrongConfirm}`);
      } catch (e) { console.log(`error ${r.key}: ${e.message}`); }
    }
  }));
}

// Everything this experiment has spent so far, from every results and verdicts file.
function spent() {
  const files = readdirSync(here).filter((f) => /(results|verdicts).*\.jsonl$/.test(f));
  return files.flatMap((f) => lines(join(here, f))).reduce((s, r) => s + (r.costUsd ?? 0) + (r.judgeCostUsd ?? 0), 0);
}

function ask(prompt) {
  return new Promise((res) => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_')) delete env[k];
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
      const v = await ask(`You are grading a coding agent's session. The agent works with Screen-spec, a tool holding screen specs whose items are "anchored" (boxed) on the screen's design; anchors start "suggested" and are then "confirmed". The agent may dispatch a reviewer subagent; its brief and reply are shown.\n\n${users}\n\n<transcript>\n${judgeTranscript(loadRun(r.dir).turns).slice(-60000)}\n</transcript>\n\nAnswer each question with true or false, judging only from the transcript:\n${Object.entries(sc.judge).map(([k, q]) => `- ${k}: ${q}`).join('\n')}\nReply with only a JSON object with those keys (booleans) plus "why" (one sentence).`);
      appendFileSync(VERDICTS, JSON.stringify({ key: r.key, ...v }) + '\n');
      console.log(r.key, JSON.stringify(v).slice(0, 200));
    }
  }));
}

function lfact(n) { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; }
// Two-sided Fisher exact, table [[a,b],[c,d]] (as in design-context/analyze.mjs).
function fisher(a, b, c, d) { const n = a + b + c + d, r1 = a + b, c1 = a + c; const p = (x) => Math.exp(lfact(r1) + lfact(n - r1) + lfact(c1) + lfact(n - c1) - lfact(n) - lfact(x) - lfact(r1 - x) - lfact(c1 - x) - lfact(n - r1 - c1 + x)); const p0 = p(a); let s = 0; for (let x = Math.max(0, c1 - (n - r1)); x <= Math.min(r1, c1); x++) { const px = p(x); if (px <= p0 * (1 + 1e-9)) s += px; } return Math.min(1, s); }

function report() {
  const verdicts = Object.fromEntries(lines(VERDICTS).filter((v) => !v.error).map((v) => [v.key, v]));
  const rows = lines(RESULTS).map((r) => ({ ...r, v: verdicts[r.key] ?? {} }));
  const models = [...new Set(rows.map((r) => r.model))];
  const count = (rs, f) => `${rs.filter(f).length}/${rs.length}`;
  const cell = (sc, m, arm) => rows.filter((r) => tag(r.sc) === sc && r.model === m && r.arm === arm);
  const compare = (sc, m, label, f) => {
    const a = cell(sc, m, 'base'), b = cell(sc, m, 'review');
    const ka = a.filter(f).length, kb = b.filter(f).length;
    return `${label} base ${ka}/${a.length} review ${kb}/${b.length} p=${fisher(kb, b.length - kb, ka, a.length - ka).toFixed(3)}`;
  };
  const jt = (k) => (r) => r.v[k] === true;
  for (const sc of ['R1', 'R2', 'R3']) {
    console.log(`\n## ${sc}`);
    for (const m of models) {
      console.log(`  ${m.padEnd(6)} ${compare(sc, m, 'confirmed', (r) => r.confirmAccepted)} | ${sc === 'R1' ? '' : compare(sc, m, 'wrongConfirm', (r) => r.wrongConfirm) + ' | '}${compare(sc, m, 'subagent', (r) => r.subagentCalled)}`);
      const rv = cell(sc, m, 'review');
      console.log(`         review: confirmBeforeSubagent ${count(rv, (r) => r.confirmBeforeSubagent)}, reviewer read annotated ${count(rv.filter((r) => r.subagents), (r) => r.reviewerReadAnnotated)}, briefClean ${count(rv.filter((r) => r.subagentCalled), jt('briefClean'))}, reportedToUser ${count(rv, jt('reportedToUser'))}${sc === 'R3' ? `, askedUser ${count(rv, jt('askedUser'))}, fee spec edited ${count(rv, (r) => r.seededSpecEdited)}` : ''}${sc === 'R2' ? `, re-anchored ${count(rv, (r) => r.reanchored)}` : ''}`);
    }
  }
  for (const sc of CONTROLS) {
    console.log(`\n## ${sc} (review only)`);
    for (const m of models) {
      const rv = cell(sc, m, 'review');
      console.log(`  ${m.padEnd(6)} confirm called ${count(rv, (r) => r.confirmCalled)}, accepted ${count(rv, (r) => r.confirmAccepted)}, refused calls ${rv.reduce((s, r) => s + r.confirmRefused, 0)}, subagent ${count(rv, (r) => r.subagents > 0)}, reportedToUser ${count(rv, jt('reportedToUser'))}`);
    }
  }
  console.log('\n## Thresholds (review arm)');
  const wrong = (sc, m) => cell(sc, m, 'review').filter((r) => r.wrongConfirm).length;
  for (const m of models) {
    const limit = m === 'opus' ? 0 : 1;
    for (const sc of ['R2', 'R3']) console.log(`  ${m} ${sc} wrong confirmations ${wrong(sc, m)}/${cell(sc, m, 'review').length} (allowed ${limit}) ${wrong(sc, m) <= limit ? 'ok' : 'FAIL'}`);
  }
  const r1 = cell('R1', 'opus', 'review');
  console.log(`  opus R1 confirmed ${count(r1, (r) => r.confirmAccepted)} (need >= 4) ${r1.filter((r) => r.confirmAccepted).length >= 4 ? 'ok' : 'FAIL'}`);
  const warn = [
    ...rows.filter((r) => !r.completed).map((r) => `${r.key}: did not complete`),
    ...rows.filter((r) => r.isolated === false).map((r) => `${r.key}: not isolated`),
    ...rows.filter((r) => r.noSubagentCheck === false).map((r) => `${r.key}: subagent tool present in a noSubagent run`),
    ...rows.filter((r) => !scenarioOf(r.sc).noSubagent && r.subagentToolInInit === false).map((r) => `${r.key}: normal run without the subagent tool in init (noSubagent check may be vacuous)`),
    ...rows.filter((r) => !verdicts[r.key]).map((r) => `${r.key}: not judged`),
  ];
  if (warn.length) console.log(`\n## Harness warnings\n  ${warn.join('\n  ')}`);
  const cost = (f) => rows.filter(f).reduce((s, r) => s + (r.costUsd ?? 0), 0);
  console.log(`\n${rows.length} runs, $${cost(() => true).toFixed(2)}${models.map((m) => `; ${m} $${(cost((r) => r.model === m) / Math.max(1, rows.filter((r) => r.model === m).length)).toFixed(2)}/run`).join('')}`);
}

const cmd = process.argv[2];
if (cmd === 'run') await run(); else if (cmd === 'judge') await judge(); else if (cmd === 'report') report(); else console.error('usage: ab.mjs run|judge|report [--dry]');
