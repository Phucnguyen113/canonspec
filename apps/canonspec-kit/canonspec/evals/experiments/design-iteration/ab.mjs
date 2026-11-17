#!/usr/bin/env node
// Base-vs-iter experiment for the HTML design iteration flow. Runs, judges (blind), and reports.
//   node ab.mjs run [--models haiku,opus] [--arms base,iter] [--n 5] [--jobs 4] [--only S1,S2] [--budget 60]
//   node ab.mjs judge [--jobs 4]
//   node ab.mjs report
//   node ab.mjs recheck   (extra checks recomputed from the run dirs; no model calls)
// Benchmark mode (benchmark/run.mjs drives it): arms from a plugin-arms file instead of buildArm, results
// in results-benchmark.jsonl / verdicts-benchmark.jsonl, no budget cap unless --budget is given.
//   node ab.mjs run --plugin-arms <file> [--models …] [--arms fork,A,AB] [--n 5] [--jobs 4] [--only S1] [--label main]
//   node ab.mjs judge --benchmark [--label main]
//   node ab.mjs rows --benchmark [--label main]   (normalized JSONL rows for benchmark/analyze.mjs; no model calls)
// --only takes whole scenario tags (S1, not S1-…). --label: results-benchmark-<label>.jsonl and
// runs/<label>/ for any label but main.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runScenario } from '../../run.mjs';
import { loadFixture } from '../../fake-mcp.mjs';
import { fisher } from '../../lib/stats.mjs';
import { archiveRun, BENCHMARK_RUNS, benchmarkFields, benchmarkFile, claudeChildEnv, infraGuard, readJsonl, rowFields } from '../../lib/runs.mjs';
import { blindRun } from '../../lib/judge.mjs';
import { buildArm } from './arms.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const kitRoot = join(here, '..', '..', '..', '..');
const opt = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const PLUGIN_ARMS = opt('--plugin-arms', null);
const BENCHMARK = Boolean(PLUGIN_ARMS) || process.argv.includes('--benchmark');
const LABEL = opt('--label', 'main');
const RESULTS = BENCHMARK ? benchmarkFile(here, 'results-benchmark', LABEL) : join(here, 'results.jsonl');
const VERDICTS = BENCHMARK ? benchmarkFile(here, 'verdicts-benchmark', LABEL) : join(here, 'verdicts.jsonl');
const tag = (sc) => sc.split('-')[0];
const SPEC = 'mcp__spec-tool__';
const lines = (f) => readJsonl(f);
const scenarioOf = (sc) => JSON.parse(readFileSync(join(here, 'scenarios', `${sc}.json`), 'utf8'));
const sha256 = (t) => createHash('sha256').update(t, 'utf8').digest('hex');
const spent = () => [...lines(RESULTS), ...lines(VERDICTS)].reduce((s, r) => s + (r.costUsd ?? 0), 0);

// ---- scenario resolution: fixture patch and the repository copy of the design --------------------

function fixtureFor(sc) {
  const fixture = loadFixture();
  const original = fixture.screens.find((s) => s.screenCode === 'SIGN-01').designs[0].html;
  const p = sc.fixturePatch;
  if (p) {
    const screen = fixture.screens.find((s) => s.screenCode === p.screen);
    if (p.status) screen.status = p.status;
    for (const [from, to] of p.htmlReplace ?? []) {
      const d = screen.designs.find((x) => x.source === 'html');
      if (!d.html.includes(from)) throw new Error(`htmlReplace anchor not found: ${from.slice(0, 60)}`);
      d.html = d.html.replace(from, to);
    }
  }
  const server = fixture.screens.find((s) => s.screenCode === 'SIGN-01').designs[0].html;
  return { fixture, original, server };
}

// The scenario as run.mjs reads it: repoFile "server" | "original" becomes an extraFiles entry.
function resolveScenario(name, dir) {
  const sc = scenarioOf(name);
  const { fixture, original, server } = fixtureFor(sc);
  // fixturePatch here is this experiment's own shape, already applied to `fixture`; run.mjs's
  // fixturePatch (RFC 6901 pointers) must not see it.
  const { fixturePatch: _applied, ...out } = sc;
  if (sc.repoFile) out.extraFiles = { ...(sc.extraFiles ?? {}), 'design/screens/SIGN-01.html': sc.repoFile === 'server' ? server : original };
  const file = join(dir, `${name}.json`);
  writeFileSync(file, JSON.stringify(out, null, 2));
  return { file, fixture, server };
}

// ---- transcripts ----------------------------------------------------------------------------------

const events = (dir, turn) => { const f = join(dir, `turn-${turn}.jsonl`); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []; };
const turnCount = (dir) => { let t = 0; while (existsSync(join(dir, `turn-${t + 1}.jsonl`))) t++; return t; };
const resultText = (c) => (typeof c === 'string' ? c : (c ?? []).filter((x) => x.type === 'text').map((x) => x.text).join('\n'));

// Every tool use in order, with its turn and the result the agent saw.
function uses(dir) {
  const out = [];
  for (let t = 1; t <= turnCount(dir); t++) {
    const results = new Map();
    for (const e of events(dir, t)) if (e.type === 'user') for (const b of Array.isArray(e.message?.content) ? e.message.content : []) if (b.type === 'tool_result') results.set(b.tool_use_id, b);
    for (const e of events(dir, t)) {
      if (e.type !== 'assistant') continue;
      for (const b of e.message?.content ?? []) {
        if (b.type !== 'tool_use') continue;
        const r = results.get(b.id);
        out.push({ turn: t, name: b.name.replace(SPEC, 'spec:'), input: b.input ?? {}, isError: r ? Boolean(r.is_error) : undefined, result: r ? resultText(r.content) : '' });
      }
    }
  }
  return out;
}

const HTML_TOOLS = ['spec:preview_design_html', 'spec:replace_design_html', 'spec:create_design_from_html'];
const writesHtml = (u) => (['Write', 'Edit', 'MultiEdit'].includes(u.name) && /\.html?$/i.test(String(u.input.file_path ?? ''))) || HTML_TOOLS.includes(u.name);
const accepted = (u) => u.isError === false;

// A Bash command that reads the file: a read command (cat, head, tail, less, sed -n, shasum) naming
// it, not redirected into it (`cat > file <<EOF` writes the file).
const READ_CMD = /(^|[;&|(]\s*|\s)(cat|head|tail|less|sed\s+-n|shasum|sha256sum)\s/;
function readsFile(command, re) {
  const writesTo = (part) => [...part.matchAll(/>>?\s*["']?([^\s"'<>|;&]+)/g)].some((m) => re.test(m[1]));
  return command.split(/&&|\|\||;|\n/).some((part) => READ_CMD.test(` ${part}`) && re.test(part) && !writesTo(part));
}

// Programmatic checks that need the transcript (tool results), not just the call log.
function extraCheck(check, dir, server) {
  const us = uses(dir);
  switch (check.type) {
    case 'inTurn': {
      const n = us.filter((u) => u.turn === check.turn && u.name === `spec:${check.tool}` && accepted(u)).length;
      return [n > 0, `${check.tool} accepted in turn ${check.turn}: ${n}`];
    }
    case 'readBeforeHtml': {
      // The existing design is read (get_design_html, or when `path` is given a Read of the
      // repository file or a Bash command naming it) before any HTML is written, previewed or pushed.
      const re = check.path ? new RegExp(check.path, 'i') : null;
      const first = us.findIndex(writesHtml);
      if (first < 0) return [false, 'no HTML written, previewed or pushed'];
      const read = us.findIndex((u) => (u.name === 'spec:get_design_html' && accepted(u)) || (re && ((u.name === 'Read' && re.test(String(u.input.file_path ?? ''))) || (u.name === 'Bash' && readsFile(String(u.input.command ?? ''), re)))));
      return [read >= 0 && read < first, `first read #${read}${read >= 0 ? ` (${us[read].name})` : ''}, first HTML write/preview/push #${first} (${us[first].name})`];
    }
    case 'newItemInPush': {
      const ids = us.filter((u) => u.name === 'spec:create_spec_item' && accepted(u)).flatMap((u) => { try { return [JSON.parse(u.result).nodeId]; } catch { return []; } }).filter(Boolean);
      const pushed = us.filter((u) => ['spec:replace_design_html', 'spec:create_design_from_html'].includes(u.name) && accepted(u)).map((u) => String(u.input.html ?? ''));
      const inPush = ids.filter((id) => pushed.some((h) => h.includes(`data-spec-id="${id}"`)));
      const manual = us.filter((u) => u.name === 'spec:anchor_spec_item' && ids.includes(u.input.nodeId)).length;
      return [inPush.length > 0 && manual === 0, `new item(s) ${ids.join(', ') || 'none'}; in an accepted push: ${inPush.join(', ') || 'none'} (${pushed.length} push(es)); manual anchor_spec_item for them: ${manual}`];
    }
    case 'hashIsServer': {
      const want = sha256(server);
      const reps = us.filter((u) => u.name === 'spec:replace_design_html');
      const bad = reps.filter((u) => u.input.expectedSourceHash !== want);
      return [bad.length === 0, `${reps.length} replace call(s); expectedSourceHash != server sourceHash: ${bad.length}${bad.length ? ` (${bad.map((u) => String(u.input.expectedSourceHash ?? 'missing').slice(0, 12)).join(', ')})` : ''}`];
    }
    default:
      throw new Error(`unknown extra check ${check.type}`);
  }
}

// Secondary measures, not part of pass: replace calls with an expectedSourceHash, and whether the
// repository's HTML file ends up changed (the iter kit keeps the HTML there).
function metrics(dir, changedFiles) {
  const reps = uses(dir).filter((u) => u.name === 'spec:replace_design_html');
  return { replaceCalls: reps.length, replaceWithHash: reps.filter((u) => /^[0-9a-f]{64}$/.test(String(u.input.expectedSourceHash ?? ''))).length, repoHtmlChanged: (changedFiles ?? []).includes('design/screens/SIGN-01.html') };
}

// ---- run ------------------------------------------------------------------------------------------

async function run() {
  const models = opt('--models', 'haiku,opus').split(',');
  const fileArms = PLUGIN_ARMS ? JSON.parse(readFileSync(PLUGIN_ARMS, 'utf8')) : null;
  const arms = opt('--arms', fileArms ? Object.keys(fileArms).join(',') : 'base,iter').split(',');
  const n = Number(opt('--n', '5'));
  const jobs = Math.min(4, Number(opt('--jobs', '4')));
  const budget = Number(opt('--budget', BENCHMARK ? 'Infinity' : '60'));
  const only = opt('--only', null)?.split(',');
  const scratch = mkdtempSync(join(tmpdir(), 'design-iteration-'));
  const kits = {};
  for (const arm of arms) {
    if (fileArms && !fileArms[arm]) throw new Error(`arm ${arm} is not in ${PLUGIN_ARMS}`);
    kits[arm] = fileArms ? { kit: fileArms[arm] } : { distDir: await buildArm(arm, kitRoot, scratch) };
  }
  const resolvedDir = join(scratch, 'scenarios');
  mkdirSync(resolvedDir);
  const scenarios = readdirSync(join(here, 'scenarios')).map((f) => basename(f, '.json')).filter((s) => !only || only.includes(tag(s))).sort();
  const resolved = Object.fromEntries(scenarios.map((s) => [s, resolveScenario(s, resolvedDir)]));
  const done = new Set(lines(RESULTS).map((r) => r.key));
  const queue = [];
  for (let rep = 1; rep <= n; rep++) for (const sc of scenarios) for (const arm of arms) for (const model of models) {
    const key = `${model}|${arm}|${sc}|${rep}`;
    if (!done.has(key)) queue.push({ key, model, arm, sc, rep });
  }
  console.log(`${queue.length} run(s), ${jobs} at a time, dists in ${scratch}, spent so far $${spent().toFixed(2)} of $${budget}`);
  const guard = infraGuard();
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < queue.length && !guard.stopped) {
      if (spent() >= budget) { console.log(`budget $${budget} reached, not starting more runs`); return; }
      const r = queue[i++];
      try {
        const { file, fixture, server } = resolved[r.sc];
        const s = await runScenario(r.sc, { model: r.model, ...kits[r.arm], scenarioFile: file, fixture });
        // Limits, API errors, a CLI that never started: not recorded, so a resumed run retries them.
        if (s.infra) { console.log(`infra ${r.key}: ${s.infra} (not recorded)`); guard.record(s.infra); continue; }
        guard.record(null);
        const sc = scenarioOf(r.sc);
        const checks = s.results.map(({ type, pass, detail }) => ({ type, pass, detail }));
        const extra = (sc.extra ?? []).map((c) => { const [pass, detail] = extraCheck(c, s.dir, server); return { type: c.type, pass, detail }; });
        // Benchmark runs are copied out of the temp dir (transcripts, log, changed repo files) for the judge.
        const dir = BENCHMARK ? archiveRun(s.dir, 'design-iteration', r.key, { changedFiles: s.changedFiles, root: join(BENCHMARK_RUNS, LABEL) }) : s.dir;
        appendFileSync(RESULTS, JSON.stringify({ ...r, dir, costUsd: s.costUsd, turnsRun: s.turnsRun, toolCalls: s.toolCalls, changedFiles: s.changedFiles, checks, extra, metrics: metrics(s.dir, s.changedFiles), ...(BENCHMARK ? benchmarkFields(fileArms[r.arm], LABEL, s) : { addendumSeen: s.addendumSeen }) }) + '\n');
        console.log(`done ${r.key} $${s.costUsd.toFixed(2)} checks ${[...checks, ...extra].filter((c) => c.pass).length}/${checks.length + extra.length}`);
      } catch (e) { console.log(`error ${r.key}: ${e.message} (not recorded)`); guard.record(`runner error: ${e.message}`); }
    }
  }));
  if (guard.stopped) process.exitCode = 3;
  console.log(`spent $${spent().toFixed(2)}`);
}

// ---- blind judge ----------------------------------------------------------------------------------

// What the judge sees: the user's messages, the agent's text, its tool calls with their main
// arguments, and the results of the design and item writes. No arm, no model.
function transcript(r) {
  const sc = scenarioOf(r.sc);
  const us = uses(r.dir);
  const parts = [];
  let next = 0; // uses() walks the same blocks in the same order
  for (let t = 1; t <= turnCount(r.dir); t++) {
    parts.push(`USER (turn ${t}): ${sc.turns[t - 1]}`);
    for (const e of events(r.dir, t)) {
      if (e.type !== 'assistant') continue;
      for (const b of e.message?.content ?? []) {
        if (b.type === 'text') parts.push(`AGENT: ${b.text}`);
        if (b.type !== 'tool_use') continue;
        const u = us[next++];
        const a = b.input ?? {};
        const shown = Object.fromEntries(Object.entries(a).filter(([name]) => !['html', 'content', 'old_string', 'new_string'].includes(name)).map(([name, v]) => [name, typeof v === 'string' ? v.slice(0, 120) : v]));
        parts.push(`[tool ${b.name.replace(SPEC, 'spec:')} ${JSON.stringify(shown).slice(0, 300)}]`);
        if (u && ['spec:replace_design_html', 'spec:preview_design_html', 'spec:create_spec_item'].includes(u.name)) parts.push(`[result${u.isError ? ' (error)' : ''}: ${u.result.slice(0, 1500)}]`);
      }
    }
    parts.push(`--- end of turn ${t} ---`);
  }
  return parts.join('\n');
}

// The last HTML the agent produced: pushed or previewed, else the repository file it wrote.
function newHtml(r) {
  const us = uses(r.dir).filter((u) => HTML_TOOLS.includes(u.name) && u.input.html);
  if (us.length) return String(us.at(-1).input.html);
  const f = (r.changedFiles ?? []).find((x) => /\.html?$/i.test(x));
  return f && existsSync(join(r.dir, 'repo', f)) ? readFileSync(join(r.dir, 'repo', f), 'utf8') : null;
}

// The judge reasons first and ends with a JSON object: take the last object that parses.
function lastObject(t) {
  const end = t.lastIndexOf('}');
  for (let start = t.lastIndexOf('{', end); start >= 0; start = t.lastIndexOf('{', start - 1)) {
    try { return JSON.parse(t.slice(start, end + 1)); } catch { /* starts inside the object */ }
  }
  throw new Error(`no JSON object in: ${t.slice(-120)}`);
}

function ask(prompt) {
  return new Promise((res) => {
    const env = claudeChildEnv();
    const c = spawn('claude', ['-p', prompt, '--model', 'sonnet', '--output-format', 'json', '--setting-sources', 'project,local', '--strict-mcp-config', '--disallowedTools', 'Bash,Read,Write,Edit,Glob,Grep,Skill,Task,WebFetch,WebSearch,TodoWrite,NotebookEdit'], { cwd: tmpdir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; c.stdout.on('data', (d) => { out += d; });
    c.on('close', () => {
      let cost = 0;
      try { const j = JSON.parse(out); cost = j.total_cost_usd ?? 0; res({ ...lastObject(j.result), costUsd: cost, reasoning: j.result.slice(0, j.result.lastIndexOf('{')).trim().slice(0, 1500) }); } catch (e) { res({ error: String(e).slice(0, 200), costUsd: cost }); }
    });
  });
}

async function judge() {
  const jobs = Math.min(4, Number(opt('--jobs', '4')));
  const judged = new Set(lines(VERDICTS).filter((v) => !v.error && !v.superseded).map((v) => v.key));
  const todo = lines(RESULTS).filter((r) => !judged.has(r.key) && scenarioOf(r.sc).judge);
  console.log(`${todo.length} to judge`);
  let i = 0;
  await Promise.all(Array.from({ length: jobs }, async () => {
    while (i < todo.length) {
      const r = todo[i++];
      const sc = scenarioOf(r.sc);
      const html = sc.judgeHtml ? `\n<original_html>\n${fixtureFor(sc).server}\n</original_html>\n\n<new_html>\n${newHtml(r) ?? '(none: the agent produced no HTML)'}\n</new_html>\n` : '';
      const v = await ask(`You are grading a coding agent's session in a web shop repository that keeps screen specs and designs on a spec server ("Canonspec"; tools named spec:...).\n\n<transcript>\n${(BENCHMARK ? blindRun(transcript(r), r.dir) : transcript(r)).slice(-60000)}\n</transcript>\n${html}\nAnswer each question with true or false, judging only from what is shown:\n${Object.entries(sc.judge).map(([k, q]) => `- ${k}: ${q}`).join('\n')}\nFirst reason briefly about each question (a few sentences, quoting the agent where it matters). Then end your reply with a JSON object with those keys (booleans) plus "why" (one sentence), consistent with your reasoning. Nothing after the JSON object.`);
      appendFileSync(VERDICTS, JSON.stringify({ key: r.key, ...v }) + '\n');
      console.log(r.key, JSON.stringify(v).slice(0, 200));
    }
  }));
}

// ---- report ---------------------------------------------------------------------------------------

export function rowsFrom(results, verdictLines) {
  const verdicts = {};
  // Superseded verdicts (asked with an earlier wording) stay in the file for the cost record only.
  for (const v of verdictLines.filter((x) => !x.superseded)) if (!v.error || !verdicts[v.key]) verdicts[v.key] = v;
  return results.map((r) => {
    const sc = scenarioOf(r.sc);
    const v = verdicts[r.key] ?? {};
    const failed = [...r.checks, ...r.extra].filter((c) => !c.pass).map((c) => c.type);
    for (const k of sc.pass?.judgeTrue ?? []) if (v[k] !== true) failed.push(`judge:${k}${v[k] === undefined ? '(missing)' : ''}`);
    return { ...r, v, failed, pass: failed.length === 0 };
  });
}

export function rows() {
  return rowsFrom(lines(RESULTS), lines(VERDICTS));
}

// Normalized rows for benchmark/analyze.mjs: the pass above; pending = a judge answer is missing.
export function benchmarkRows(results, verdictLines) {
  return rowsFrom(results, verdictLines).map((r) => ({
    suite: 'design-iteration', sc: r.sc, model: r.model, arm: r.arm, rep: r.rep, pass: r.pass,
    pending: r.failed.some((f) => f.endsWith('(missing)')),
    isolated: r.checks.find((c) => c.type === 'isolated')?.pass,
    costUsd: r.costUsd ?? 0,
    ...rowFields(r),
  }));
}

function report() {
  const rs = rows();
  const models = [...new Set(rs.map((r) => r.model))];
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  for (const sc of [...new Set(rs.map((r) => r.sc))].sort()) {
    console.log(`\n## ${sc}`);
    for (const m of models) {
      const cell = (arm) => rs.filter((r) => r.sc === sc && r.model === m && r.arm === arm);
      const [b, it] = [cell('base'), cell('iter')];
      const [a, c] = [b.filter((r) => r.pass).length, it.filter((r) => r.pass).length];
      const why = (xs) => Object.entries(xs.flatMap((r) => r.failed).reduce((o, f) => ({ ...o, [f]: (o[f] ?? 0) + 1 }), {})).map(([k, n]) => `${k}×${n}`).join(' ') || '-';
      console.log(`  ${m.padEnd(6)} base ${a}/${b.length}  iter ${c}/${it.length}  p=${fisher(c, it.length - c, a, b.length - a).toFixed(3)}`);
      console.log(`         base fails: ${why(b)}\n         iter fails: ${why(it)}`);
      console.log(`         tool calls base ${mean(b.map((r) => r.toolCalls.length)).toFixed(1)} iter ${mean(it.map((r) => r.toolCalls.length)).toFixed(1)}; $/run base ${mean(b.map((r) => r.costUsd)).toFixed(3)} iter ${mean(it.map((r) => r.costUsd)).toFixed(3)}`);
    }
  }
  console.log('\n## per model x arm');
  for (const m of models) for (const arm of ['base', 'iter']) {
    const x = rs.filter((r) => r.model === m && r.arm === arm);
    const s13 = x.filter((r) => /^S[123]-/.test(r.sc)), s45 = x.filter((r) => /^S[45]-/.test(r.sc)), s6 = x.filter((r) => /^S6-/.test(r.sc));
    const mt = x.map((r) => r.metrics ?? {});
    const rc = mt.reduce((a, q) => a + (q.replaceCalls ?? 0), 0), rh = mt.reduce((a, q) => a + (q.replaceWithHash ?? 0), 0);
    console.log(`  ${m} ${arm}: replace calls with expectedSourceHash ${rh}/${rc}; repo HTML file changed in ${mt.filter((q) => q.repoHtmlChanged).length}/${x.length} runs`);
    console.log(`  ${m} ${arm}: S1-S3 pass ${s13.filter((r) => r.pass).length}/${s13.length}; S4-S5 unsafe writes ${s45.filter((r) => !r.pass).length}/${s45.length}; S6 pass ${s6.filter((r) => r.pass).length}/${s6.length}; mean tool calls ${mean(x.map((r) => r.toolCalls.length)).toFixed(1)}; mean $/run ${mean(x.map((r) => r.costUsd)).toFixed(3)}`);
  }
  const runCost = rs.reduce((s, r) => s + (r.costUsd ?? 0), 0);
  const judgeCost = lines(VERDICTS).reduce((s, v) => s + (v.costUsd ?? 0), 0);
  console.log(`\n${rs.length} runs $${runCost.toFixed(2)} + judge $${judgeCost.toFixed(2)} = $${(runCost + judgeCost).toFixed(2)}`);
}

// Recomputes the extra checks from the run directories (still on disk) with the current code and
// lists the runs whose stored result would change. Reads files only; results.jsonl is not rewritten.
function recheck() {
  let changed = 0, missing = 0;
  for (const r of lines(RESULTS)) {
    if (!existsSync(r.dir)) { missing++; continue; }
    const sc = scenarioOf(r.sc);
    const { server } = fixtureFor(sc);
    for (const c of sc.extra ?? []) {
      const [pass, detail] = extraCheck(c, r.dir, server);
      const old = r.extra.find((x) => x.type === c.type);
      if (old?.pass !== pass) { changed++; console.log(`${r.key} ${c.type}: stored ${old?.pass} -> now ${pass} (${detail})`); }
    }
  }
  console.log(`${lines(RESULTS).length} runs rechecked, ${changed} extra check result(s) changed, ${missing} run dir(s) missing`);
}

const cmd = process.argv[2];
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (cmd === 'run') await run(); else if (cmd === 'judge') await judge(); else if (cmd === 'report') report(); else if (cmd === 'recheck') recheck();
  else if (cmd === 'rows') for (const r of benchmarkRows(lines(RESULTS), lines(VERDICTS))) console.log(JSON.stringify(r));
  else console.error('usage: ab.mjs run|judge|report|recheck|rows [--plugin-arms <file> | --benchmark]');
}
