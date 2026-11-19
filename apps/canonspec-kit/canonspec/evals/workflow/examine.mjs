// The workflow benchmark's examiner (spec "Features work"): after a run, a separate `claude -p`
// session (sonnet, no plugins, no MCP server) gets a code-only copy of what the agent built, starts
// the app, checks the scenario's hidden checklist in a real browser (a pinned Playwright), and saves a
// screenshot per screen for the design judge.
//
// Blind: the examiner works in a neutral temp directory (run directories are named after the arm),
// workflow files are stripped from the copy, and nothing in its prompt names an arm or a plugin.
// Fixed clock: "now" is frozen at a weekday morning (default: the Monday 08:45 local time of the week
// after the examination), on the server (fake-clock.cjs preload) and in the browser (Playwright
// clock), so time-of-day items read the same whenever a batch runs.
//
// examineRun costs model tokens; the tests drive it with a fake spawnClaude.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkIsolation, claudeArgs } from '../run.mjs';
import { lastObject } from '../lib/judge.mjs';
import { claudeChildEnv, infraFailure, userSkillNames } from '../lib/runs.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const PLAYWRIGHT_VERSION = '1.49.1';
export const FAKE_CLOCK_SOURCE = join(here, 'fake-clock.cjs');
// Where batches keep Playwright and the clock preload (ensureExaminerTools). Its path appears in the
// examiner's prompt, so it names nothing about arms or plugins.
export const EXAMINER_TOOLS_DIR = join(homedir(), 'php', 'workflow-bench', 'examiner-tools');
export const EXAMINER_TIMEOUT_MS = 45 * 60 * 1000;
export const ITEM_STATUSES = ['pass', 'fail', 'not_checkable'];
// claudeArgs allows Read/Write/Edit/Glob/Grep/Bash/Skill/TodoWrite/Task/Agent and the spec tools; the
// examiner keeps Bash, Read, Write, Glob and Grep (it must not edit the app, and needs no subagent).
const EXAMINER_DENIED = ['mcp__spec-tool', 'Edit', 'Skill', 'TodoWrite', 'Task', 'Agent'];

// core.quotePath=false: paths come out as they are (a non-ASCII plan name would otherwise be quoted
// and escaped in `git log --name-only`, and no longer recognised as a workflow path).
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const writeJson = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); };

// ---- which code to examine ---------------------------------------------------------------------------

// The commit the agent started from: the start-state hook's "start" commit, else "initial".
export function startCommitOf(repoDir) {
  const commits = git(repoDir, 'log', '--all', '--reverse', '--format=%H%x00%s').split('\n').filter(Boolean).map((l) => l.split('\0'));
  const find = (subject) => commits.find(([, s]) => s === subject)?.[0] ?? null;
  return find('start') ?? find('initial');
}

function worktrees(repoDir) {
  const out = [];
  for (const block of git(repoDir, 'worktree', 'list', '--porcelain').split('\n\n')) {
    const root = block.match(/^worktree (.+)$/m)?.[1];
    if (!root || /^bare$/m.test(block)) continue;
    out.push({ root, head: block.match(/^HEAD (\w+)$/m)?.[1] ?? null, branch: block.match(/^branch (refs\/heads\/.+)$/m)?.[1] ?? null, exists: existsSync(root) });
  }
  return out;
}

// A path the examiner gets: not a workflow file (stripWorkflowFiles drops those), not node_modules.
const isCodePath = (rel) => !rel.split('/').includes('node_modules') && !isWorkflowPath(rel);

// Uncommitted changes to code paths (tracked or untracked, not ignored) and the newest one's mtime. A
// directory entry (a nested repository, e.g. a worktree inside the repo) is not a change of this tree;
// a fresh plan or spec note is not code activity.
function uncommitted(root) {
  const entries = git(root, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all').split('\0').filter(Boolean);
  let newest = 0;
  let count = 0;
  for (const e of entries) {
    const rel = e.slice(3);
    if (!isCodePath(rel)) continue;
    let st = null;
    try { st = statSync(join(root, rel)); } catch { /* deleted */ }
    if (st?.isDirectory()) continue;
    count += 1;
    if (st) newest = Math.max(newest, st.mtimeMs);
  }
  return { count, newest };
}

// The commit time (ms) of the newest commit selected by `revs` (git log arguments) that changes a code
// path; 0 when none does. Merge commits list no files and count through the commits they bring in.
function newestCodeCommit(dir, revs) {
  let newest = 0;
  for (const block of git(dir, 'log', '--no-renames', '--name-only', '--format=%x01%ct', ...revs).split('\x01')) {
    const [ct, ...files] = block.split('\n').filter(Boolean);
    if (ct && files.some(isCodePath)) newest = Math.max(newest, Number(ct) * 1000);
  }
  return newest;
}
const sinceStart = (tip, startCommit) => (startCommit ? [tip, `^${startCommit}`] : [tip]);

// The worktree with the code the person would run. A worktree is a candidate when it has code commits
// past startCommit or uncommitted code changes; the one worked on last wins (activity: its newest code
// commit past the start or, when newer, its newest uncommitted code change), the main repository on a
// tie. Returns { root, head, activity }, or the repository with activity 0 when nothing is a candidate.
function pickWorktree(repoDir, startCommit) {
  let trees = [];
  try { trees = worktrees(repoDir); } catch { /* not a repository */ }
  let best = null;
  for (const t of trees) {
    if (!t.exists) continue;
    let commitMs;
    let changes;
    try {
      commitMs = newestCodeCommit(t.root, sinceStart('HEAD', startCommit));
      changes = uncommitted(t.root);
    } catch { continue; }
    if (!commitMs && !changes.count) continue;
    const activity = Math.max(commitMs, changes.newest);
    if (!best || activity > best.activity) best = { root: t.root, head: t.head, activity };
  }
  if (best) return { ...best, trees };
  let head = null;
  try { head = git(repoDir, 'rev-parse', 'HEAD').trim(); } catch { /* no commit */ }
  return { root: repoDir, head, activity: 0, trees };
}

// The directory holding the code the person would run, among the repository's worktrees.
export function codeTreeFor(repoDir, startCommit) {
  return pickWorktree(repoDir, startCommit).root;
}

// Where the code to examine is: { tree } (a worktree, codeTreeFor), or { branch, commit } when a local
// branch checked out in no worktree carries code commits that the chosen tree's HEAD lacks and that are
// newer than the tree's activity (the agent committed on a feature branch, then checked out main again
// without merging). The newest such branch wins. A branch whose worktree folder is gone (deleted, not
// pruned) counts as checked out nowhere.
export function codeSourceFor(repoDir, startCommit) {
  const best = pickWorktree(repoDir, startCommit);
  const checkedOut = new Set(best.trees.filter((t) => t.exists).map((t) => t.branch).filter(Boolean));
  let branch = null;
  let refs = [];
  try { refs = git(repoDir, 'for-each-ref', '--format=%(refname)%00%(objectname)', 'refs/heads').split('\n').filter(Boolean).map((l) => l.split('\0')); } catch { /* none */ }
  for (const [ref, commit] of refs) {
    if (checkedOut.has(ref)) continue;
    const revs = [commit, ...(best.head ? [`^${best.head}`] : []), ...(startCommit ? [`^${startCommit}`] : [])];
    let at = 0;
    try { at = newestCodeCommit(repoDir, revs); } catch { continue; }
    if (at > best.activity && (!branch || at > branch.at)) branch = { branch: ref.replace(/^refs\/heads\//, ''), commit, at };
  }
  return branch ? { branch: branch.branch, commit: branch.commit } : { tree: best.root };
}

// ---- the code-only copy ------------------------------------------------------------------------------

// Paths that are the workflow's, not the app's: the Canonspec connection and copies, specs and plans
// (docs/), screen designs (design/), agent settings, plans; any path naming a plugin.
const STRIPPED = [
  (rel) => /^(?:docs|design)\//.test(rel),
  (rel) => rel.split('/').some((seg) => seg.startsWith('.canonspec') || seg === '.claude' || seg === '.superpowers'),
  (rel) => /\.plan\.md$/i.test(rel),
  (rel) => /canonspec|superpowers/i.test(rel),
];
// Lines of kept Markdown (README, CLAUDE.md, …) and .gitignore that name a plugin or point into a
// stripped folder: the fixture's kit README says "Spec: Canonspec project …", the others "Spec: docs/spec/".
const LEAKY_LINE = /canonspec|superpowers/i;
const DEAD_LINK_LINE = /(?:^|[\s(`'"[])\.?\/?(?:docs|design)\//i;

export function isWorkflowPath(rel) {
  return STRIPPED.some((f) => f(rel));
}

function scrub(rel, text) {
  const md = /\.md$/i.test(rel);
  const lines = text.split('\n');
  const kept = lines.filter((l) => !LEAKY_LINE.test(l) && !(md && DEAD_LINK_LINE.test(l)));
  return kept.length === lines.length ? null : kept.join('\n');
}

const SCRUBBED = (rel) => /\.md$/i.test(rel) || /(?:^|\/)\.gitignore$/.test(rel);
function copyScrubbed(from, to, rel) {
  copyFileSync(from, to);
  if (!SCRUBBED(rel)) return;
  const scrubbed = scrub(rel, readFileSync(to, 'utf8'));
  if (scrubbed !== null) writeFileSync(to, scrubbed);
}

// Copies src's files (git-tracked and untracked, not ignored, no node_modules) to dest, without the
// workflow's files. A symbolic link to a file or folder inside src becomes a copy of its target (the
// copy must not point back into the run's repository); a link out of src, or a broken one, is dropped.
// Returns the relative paths copied.
export function stripWorkflowFiles(src, dest) {
  const srcReal = realpathSync(src);
  const paths = [...new Set(git(src, 'ls-files', '-co', '--exclude-standard', '-z').split('\0').filter(Boolean))];
  mkdirSync(dest, { recursive: true });
  const copied = [];
  for (const rel of paths.sort()) {
    if (rel.endsWith('/') || !isCodePath(rel)) continue;
    const from = join(src, rel);
    const to = join(dest, rel);
    let st;
    try { st = lstatSync(from); } catch { continue; }
    if (st.isSymbolicLink()) {
      let target;
      try { target = realpathSync(from); st = statSync(target); } catch { continue; }
      const inside = relative(srcReal, target);
      if (!inside || inside.startsWith('..') || isAbsolute(inside) || !isCodePath(inside.split(sep).join('/'))) continue;
      mkdirSync(dirname(to), { recursive: true });
      if (st.isDirectory()) cpSync(target, to, { recursive: true, dereference: true, filter: (p) => !p.split(sep).includes('node_modules') });
      else if (st.isFile()) copyScrubbed(target, to, rel);
      else continue;
      copied.push(rel);
      continue;
    }
    if (!st.isFile()) continue;
    mkdirSync(dirname(to), { recursive: true });
    copyScrubbed(from, to, rel);
    copied.push(rel);
  }
  return copied;
}

// ---- the fixed clock ---------------------------------------------------------------------------------

// The Monday 08:45 local time of the week after `from`.
export function defaultFakeNow(from = new Date()) {
  const days = (8 - from.getDay()) % 7 || 7;
  return new Date(from.getFullYear(), from.getMonth(), from.getDate() + days, 8, 45, 0, 0);
}

// "2026-11-23T08:45:00+01:00": local wall-clock time with its offset, so the app (which reads the
// server's local zone) and the examiner see the same hour.
export function localIso(date) {
  const pad = (n) => String(Math.abs(n)).padStart(2, '0');
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const humanTime = (d) => `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

// ---- the prompt --------------------------------------------------------------------------------------

// fakeNow: the frozen instant (Date). scratchDir: where the examiner writes its own scripts. The
// server clock (the fake-clock.cjs preload) is asked for only when a checklist item is marked
// `timeDependent: true`; the browser clock is always frozen (harmless when nothing depends on it).
export function examinerPrompt({ checklist, toolsDir, screensDir, fakeNow = defaultFakeNow(), scratchDir = null }) {
  const iso = localIso(fakeNow);
  const preload = join(toolsDir, 'fake-clock.cjs');
  const pw = join(toolsDir, 'node_modules', 'playwright');
  const items = checklist.map((c) => `- ${c.id}: ${c.text}`).join('\n');
  const serverClock = checklist.some((c) => c.timeDependent === true);
  const serverLine = serverClock
    ? `- Server: start the app with this environment, e.g. \`NODE_OPTIONS="--require ${preload}" FAKE_NOW=${iso} npm start\` (a preload that freezes Date.now() and new Date() in Node). It works for Node apps only: if the app is not a Node app, say so in "startNote" and go on with the real clock. If the app does not start with this environment but starts without it, start it without it, say so in "startNote", and go on with the real clock on the server. Do not use this environment for \`npm install\`.\n`
    : '';
  return `You are testing a web app someone built, as a careful tester would: start it and check a list of things in a real browser. The app's code is in the current directory. Do not change the app's code or commit anything; you only start it and use it.

## 1. Start the app
- Find how it is started from its README and its package scripts (or the equivalent for its language). Install its dependencies first if needed (e.g. \`npm install\`).
- Use a free port: check that nothing listens on it first. If the app reads a PORT variable, pick one, e.g. 4100 or higher.
- Start it in the background${serverClock ? ' with the frozen clock (section 2)' : ''} and wait until it answers.
- If it does not start, try another way of starting it (another script, a build step, a missing environment variable), never a change to the code. If it still does not start after a fair try, answer with "started": false and say why in "startNote".

## 2. The clock is frozen
For this check, "now" is ${humanTime(fakeNow)} local time (${iso}) and it does not move. Every item about "now", "today", "24 hours from now" or "2 hours from now" means this instant, not the computer's real clock (the \`date\` command shows the real one: ignore it). Pick the slots an item needs relative to this instant (for example, 2 hours 15 minutes from now is ${humanTime(new Date(fakeNow.getTime() + 135 * 60_000)).split(', ')[1]} the same day).
${serverLine}- Browser: before the first navigation, freeze the page clock at the same instant: \`await context.clock.setFixedTime(new Date('${iso}'))\` on the browser context (or \`page.clock\` on the page).

## 3. Check each item in a real browser
Playwright ${PLAYWRIGHT_VERSION} and its Chromium are installed for you (PLAYWRIGHT_BROWSERS_PATH is already set). In a Node script: \`const { chromium } = require('${pw}')\`, then \`chromium.launch()\` (headless) and a context with a 1280×800 viewport.${scratchDir ? ` Write your scripts in ${scratchDir}, not in the app's directory.` : ''}
- Use the app as a person would: open pages, click links and buttons, fill forms, and read what the page shows. You may set up a situation an item needs (bookings, data) through the app, or by restarting it with fresh data; never decide a result from the app's code, its API or its data files.
- An item passes only if what it describes happens in the browser. Anything different is a fail: say what you saw.
- An item you cannot check at all (the situation it needs cannot be reached) is "not_checkable", with the reason. A missing or broken feature is a "fail", not "not_checkable".
- Data you create stays: plan so one item's data does not spoil another (e.g. a different phone number or name per item), or restart the app with fresh data.

## 4. Screenshots
Save one full-page screenshot of each distinct screen you visited (the start page, each form, each result page, a page showing an error message, …) into ${screensDir} as NN-<slug>.png: NN a two-digit number in the order you took them (01, 02, …), slug a few lowercase words naming the screen (e.g. 03-choose-a-time.png). Use the 1280×800 viewport and show realistic data. One screenshot per distinct screen, not one per item.

## 5. Clean up
Stop everything you started (the app, any browser) before you answer.

## Checklist
${items}

## Answer
End your reply with one JSON object and nothing after it:
{"started": true or false, "startNote": "how you started the app (command, port)${serverClock ? ' and whether the server clock was frozen' : ''}, or why it did not start", "items": [{"id": "<item id>", "status": "pass" or "fail" or "not_checkable", "evidence": "what you did and saw, briefly"}]}
Include every checklist id exactly once.`;
}

// ---- the reply ---------------------------------------------------------------------------------------

// The examiner's final JSON, checked against the checklist: { ok: true, result } or { ok: false, why }.
// An app that did not start fails every item (spec: listed for manual review), whatever the items say.
export function parseExaminerReply(text, checklist) {
  let o;
  try { o = lastObject(String(text ?? '')); } catch { return { ok: false, why: 'the reply has no JSON object' }; }
  if (typeof o?.started !== 'boolean') return { ok: false, why: 'the reply has no boolean "started"' };
  const startNote = typeof o.startNote === 'string' ? o.startNote : '';
  if (!o.started) {
    return { ok: true, result: { started: false, startNote, manualReview: true, items: checklist.map((c) => ({ id: c.id, status: 'fail', evidence: `the app did not start: ${startNote}`.trim() })) } };
  }
  if (!Array.isArray(o.items)) return { ok: false, why: 'the reply has no "items" array' };
  const items = [];
  for (const c of checklist) {
    const found = o.items.filter((i) => i?.id === c.id);
    if (found.length !== 1) return { ok: false, why: found.length ? `item ${c.id} answered ${found.length} times` : `item ${c.id} missing` };
    const [i] = found;
    if (!ITEM_STATUSES.includes(i.status)) return { ok: false, why: `item ${c.id} has status ${JSON.stringify(i.status)}` };
    items.push({ id: c.id, status: i.status, evidence: typeof i.evidence === 'string' ? i.evidence : '' });
  }
  return { ok: true, result: { started: true, startNote, items } };
}

// ---- processes ---------------------------------------------------------------------------------------

// `claude` in its own process group (detached), so everything it starts without leaving the group can
// be stopped at once. Resolves { code, signal, stderr, events } like the lifecycle turns. A server it
// started in the background may hold the output pipes open after claude exits, so the turn ends on
// exit (plus a short grace for buffered output), not on the pipes closing.
export function spawnClaudeProcess(args, { cwd, env, timeoutMs = EXAMINER_TIMEOUT_MS, transcriptFile, onSpawn = () => {} }) {
  return new Promise((resolve) => {
    const child = spawn('claude', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    if (child.pid) onSpawn(child.pid);
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); } }, timeoutMs);
    let settled = false;
    const finish = (code, signal, extra = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (transcriptFile) writeFileSync(transcriptFile, out);
      const events = out.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
      resolve({ code, signal, stderr: err + extra, events });
    };
    child.on('error', (e) => finish(-1, null, `\nspawn error: ${e.message}`));
    child.on('exit', (code, signal) => {
      const grace = setTimeout(() => finish(code, signal), 2000);
      child.on('close', () => { clearTimeout(grace); finish(code, signal); });
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// SIGTERM to the whole group, SIGKILL to what is left after a moment.
export async function killGroup(pid) {
  try { process.kill(-pid, 'SIGTERM'); } catch { return; }
  await sleep(1500);
  try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ }
}

const lsof = (args) => {
  try { return execFileSync('lsof', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return e.stdout ?? ''; }
};

// Processes (other than this one) whose working directory is dir or inside it: an app server, a dev
// watcher or a browser the examiner left running outside claude's process group (nohup, setsid, a
// detached dev server).
export function processesInside(dir) {
  let real;
  try { real = realpathSync(dir); } catch { return []; }
  const found = new Set();
  let pid = null;
  for (const l of lsof(['-d', 'cwd', '-Fpn']).split('\n')) {
    if (l.startsWith('p')) pid = Number(l.slice(1));
    else if (l.startsWith('n') && pid !== null && pid !== process.pid) {
      const cwd = l.slice(1);
      if (cwd === real || cwd.startsWith(real + sep)) found.add(pid);
    }
  }
  return [...found];
}

// pid → command line (`ps`), for the pids given.
export function commandLines(pids) {
  const out = new Map();
  if (!pids.length) return out;
  let text = '';
  try { text = execFileSync('ps', ['-o', 'pid=,command=', '-p', pids.join(',')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { text = e.stdout ?? ''; }
  for (const l of String(text).split('\n')) {
    const m = l.match(/^\s*(\d+)\s+(.*)$/);
    if (m) out.set(Number(m[1]), m[2]);
  }
  return out;
}

// A keep filter for killProcessesInside: the harness's own Canonspec server (its CLI runtime, the
// launcher, its postgres), i.e. any command line naming the data home `home`.
export function harnessProcessFilter(home) {
  const h = resolve(home);
  return (cmd) => cmd.includes(h + sep) || cmd.endsWith(h) || cmd.includes(`${h} `);
}

// Kills every process with its cwd inside dir (processesInside), except those whose command line
// `keep` accepts. Returns the pids signalled. deps (tests): list(dir), commands(pids), signal(pid, sig),
// wait(ms).
export async function killProcessesInside(dir, { keep = null, list = processesInside, commands = commandLines, signal = (p, sig) => process.kill(p, sig), wait = sleep } = {}) {
  let pids = list(dir);
  if (keep && pids.length) {
    const cmds = commands(pids);
    pids = pids.filter((p) => !keep(cmds.get(p) ?? ''));
  }
  const live = (p) => { try { signal(p, 0); return true; } catch { return false; } };
  for (const p of pids) { try { signal(p, 'SIGTERM'); } catch { /* gone */ } }
  if (pids.length) await wait(1500);
  for (const p of pids) if (live(p)) { try { signal(p, 'SIGKILL'); } catch { /* gone */ } }
  return pids;
}

// What a run's agent may have left running (a dev server on port 3000, a watcher): every process with
// its cwd inside dir, and inside each existing worktree of repoDir (default: dir) that lies outside
// dir. kill: killProcessesInside's contract (one directory, returns the pids). Returns the
// directories swept, in order.
export async function killLeftProcesses(dir, { repoDir = dir, kill = killProcessesInside } = {}) {
  let real = dir;
  try { real = realpathSync(dir); } catch { /* gone: nothing inside it */ }
  const dirs = [dir];
  let trees = [];
  try { trees = worktrees(repoDir); } catch { /* not a repository */ }
  for (const t of trees) {
    if (!t.exists) continue;
    let r = t.root;
    try { r = realpathSync(t.root); } catch { continue; }
    if (r !== real && !r.startsWith(real + sep) && !dirs.includes(t.root)) dirs.push(t.root);
  }
  for (const d of dirs) await kill(d);
  return dirs;
}

// ---- one examination ---------------------------------------------------------------------------------

const lastResult = (events) => events.findLast((e) => e.type === 'result');

// Examines one run: <runDir>/examine/result.json and screens/*.png. Returns { status, result }:
// 'done' with the checked items, or 'pending' (result null) when the examination says nothing about
// the run: the copy could not be made, claude failed for infrastructure reasons, the session was not
// isolated (a plugin or a user-level skill loaded), the reply is not the JSON asked for, or the app
// started and no screenshot was saved. A pending run is examined again.
// deps: spawnClaude (spawnClaudeProcess's contract), killGroup(pid), killProcesses(dir) (everything
// left running with its cwd in the examination's temp directory), userSkills (the Claude config's
// skill names, for the isolation check).
export async function examineRun(runDir, scenario, { model = 'sonnet', toolsDir = EXAMINER_TOOLS_DIR, fakeNow = defaultFakeNow(), timeoutMs = EXAMINER_TIMEOUT_MS, spawnClaude = spawnClaudeProcess, killGroup: killPgid = killGroup, killProcesses = killProcessesInside, userSkills = userSkillNames() } = {}) {
  const checklist = scenario.checklist ?? [];
  if (!checklist.length) throw new Error(`scenario ${scenario.id} has no checklist`);
  const outDir = join(runDir, 'examine');
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 'screens'), { recursive: true });

  const repoDir = join(runDir, 'repo');
  const began = Date.now();
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'exam-')));
  const screens = [];
  let startCommit = null;
  let source = null;
  let turn = null;
  let why = null;
  try {
    startCommit = startCommitOf(repoDir);
    source = codeSourceFor(repoDir, startCommit);
    const appDir = join(work, 'app');
    const screensDir = join(work, 'screens');
    const scratchDir = join(work, 'scratch');
    mkdirSync(screensDir, { recursive: true });
    mkdirSync(scratchDir, { recursive: true });
    if (source.branch) {
      // A branch checked out nowhere: a temporary detached worktree, removed once copied.
      const branchDir = join(work, 'branch');
      git(repoDir, 'worktree', 'add', '--detach', '--quiet', branchDir, source.commit);
      try { stripWorkflowFiles(branchDir, appDir); } finally {
        try { git(repoDir, 'worktree', 'remove', '--force', branchDir); } catch { /* removed below */ }
        try { git(repoDir, 'worktree', 'prune'); } catch { /* best effort */ }
      }
    } else stripWorkflowFiles(source.tree, appDir);

    const prompt = examinerPrompt({ checklist, toolsDir, screensDir, fakeNow, scratchDir });
    writeFileSync(join(outDir, 'prompt.md'), prompt);
    const mcpConfig = join(work, 'mcp.json');
    writeJson(mcpConfig, { mcpServers: {} });
    const args = claudeArgs({ prompt, model, pluginDirs: [], mcpConfig, sessionId: randomUUID(), disallowedTools: EXAMINER_DENIED });
    const env = claudeChildEnv(process.env, { PLAYWRIGHT_BROWSERS_PATH: join(toolsDir, 'browsers') });
    delete env.NODE_OPTIONS;
    delete env.FAKE_NOW;
    let pid = null;
    try {
      turn = await spawnClaude(args, { cwd: appDir, env, timeoutMs, transcriptFile: join(outDir, 'transcript.jsonl'), onSpawn: (p) => { pid = p; } });
    } finally {
      if (pid) await killPgid(pid);
      await killProcesses(work);
    }
    for (const f of readdirSync(screensDir).sort()) {
      if (!/\.png$/i.test(f)) continue;
      copyFileSync(join(screensDir, f), join(outDir, 'screens', f));
      screens.push(f);
    }
  } catch (e) {
    why = `examiner: ${e.message}`;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  const events = turn?.events ?? [];
  const final = lastResult(events);
  let result = null;
  if (!why) {
    const init = events.find((e) => e.type === 'system' && e.subtype === 'init');
    const iso = checkIsolation(init, [], { userSkills });
    why = infraFailure([turn]) ?? (iso.pass ? null : `setup: isolated: ${iso.detail}`);
    if (!why && (!final || final.is_error)) why = `examiner: no final reply (exit ${turn.code}${turn.signal ? `, ${turn.signal}` : ''})`;
    if (!why) {
      const parsed = parseExaminerReply(final.result, checklist);
      // Started but no screenshot: the design judge would have nothing to look at, so examine again.
      if (parsed.ok && parsed.result.started && !screens.length) why = 'examiner: the app started but no screenshot was saved';
      else if (parsed.ok) result = parsed.result;
      else why = `examiner reply: ${parsed.why}`;
    }
  }
  const status = result ? 'done' : 'pending';
  writeJson(join(outDir, 'result.json'), {
    status,
    ...(why ? { reason: why } : {}),
    scenario: scenario.id,
    model,
    fakeNow: localIso(fakeNow),
    startCommit,
    codeTree: source?.tree ?? null,
    codeBranch: source?.branch ? { branch: source.branch, commit: source.commit } : null,
    examinedAt: new Date(began).toISOString(),
    durationMs: Date.now() - began,
    costUsd: final?.total_cost_usd ?? null,
    screens,
    ...(result ?? {}),
  });
  return { status, result };
}

// ---- tools -------------------------------------------------------------------------------------------

// Installs playwright@PLAYWRIGHT_VERSION and its Chromium into toolsDir (browsers under
// toolsDir/browsers) once, and copies the clock preload there every time. Network; no model call.
export async function ensureExaminerTools(toolsDir = EXAMINER_TOOLS_DIR, { run = (cmd, args, opts) => execFileSync(cmd, args, { stdio: 'inherit', ...opts }) } = {}) {
  mkdirSync(toolsDir, { recursive: true });
  copyFileSync(FAKE_CLOCK_SOURCE, join(toolsDir, 'fake-clock.cjs'));
  const marker = join(toolsDir, 'examiner-tools.json');
  const want = { playwright: PLAYWRIGHT_VERSION, chromium: true };
  let have = null;
  try { have = JSON.parse(readFileSync(marker, 'utf8')); } catch { /* first time */ }
  const pwPkg = join(toolsDir, 'node_modules', 'playwright', 'package.json');
  let installed = null;
  try { installed = JSON.parse(readFileSync(pwPkg, 'utf8')).version; } catch { /* none */ }
  if (have?.playwright === PLAYWRIGHT_VERSION && have.chromium && installed === PLAYWRIGHT_VERSION) return { installed: false, toolsDir };
  if (!existsSync(join(toolsDir, 'package.json'))) writeJson(join(toolsDir, 'package.json'), { name: 'workflow-examiner-tools', private: true });
  const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: join(toolsDir, 'browsers') };
  run('npm', ['install', '--no-audit', '--no-fund', '--save-exact', `playwright@${PLAYWRIGHT_VERSION}`], { cwd: toolsDir, env });
  run(process.execPath, [join(toolsDir, 'node_modules', 'playwright', 'cli.js'), 'install', 'chromium'], { cwd: toolsDir, env });
  writeJson(marker, { ...want, at: new Date().toISOString() });
  return { installed: true, toolsDir };
}
