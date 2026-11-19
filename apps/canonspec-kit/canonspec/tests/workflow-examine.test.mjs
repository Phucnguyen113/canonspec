// Workflow benchmark examiner (evals/workflow/examine.mjs): which tree is examined, the code-only
// copy, the prompt, the reply rules, the frozen clock preload. Fakes only: no model call.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeSourceFor, codeTreeFor, defaultFakeNow, examineRun, EXAMINER_TOOLS_DIR, examinerPrompt, FAKE_CLOCK_SOURCE, killGroup, localIso, processesInside, parseExaminerReply, spawnClaudeProcess, startCommitOf, stripWorkflowFiles } from '../evals/workflow/examine.mjs';

const made = [];
const tmp = (name) => { const dir = realpathSync(mkdtempSync(join(tmpdir(), `cs-wf-exam-${name}-`))); made.push(dir); return dir; };
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }); });
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, encoding: 'utf8' });
const write = (dir, rel, text) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text); };
const head = (dir) => git(dir, 'rev-parse', 'HEAD').trim();

// A run's repo as runLifecycle leaves it: "initial", then the start-state hook's "start".
function runRepo(runDir = tmp('run')) {
  const repo = join(runDir, 'repo');
  mkdirSync(repo, { recursive: true });
  write(repo, 'README.md', '# Clinic Booking\n');
  write(repo, '.gitignore', 'node_modules/\ndata/\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  write(repo, 'package.json', '{"scripts":{"start":"node server.js"}}\n');
  write(repo, 'server.js', 'console.log("app")\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'start');
  return { runDir, repo };
}
// A commit made long ago (git commit times have 1 s resolution: "newer" must be unambiguous).
const commitOld = (dir, msg) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', msg], { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' } });

// ---- startCommitOf / codeTreeFor ----------------------------------------------------------------

test('startCommitOf finds the "start" commit, else "initial"', () => {
  const { repo } = runRepo();
  assert.equal(startCommitOf(repo), head(repo));
  const other = tmp('initial-only');
  write(other, 'a.txt', 'a');
  git(other, 'init', '-q', '-b', 'main');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'initial');
  assert.equal(startCommitOf(other), head(other));
});

test('codeTreeFor: no worktree and no change → the repository', () => {
  const { repo } = runRepo();
  assert.equal(codeTreeFor(repo, head(repo)), repo);
});

test('codeTreeFor: a worktree with a new commit → that worktree', () => {
  const { runDir, repo } = runRepo();
  const start = head(repo);
  const wt = join(runDir, 'wt-feature');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', wt);
  write(wt, 'reschedule.js', 'export {}\n');
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', 'reschedule');
  assert.equal(codeTreeFor(repo, start), realpathSync(wt));
});

test('codeTreeFor: work merged back into the repository → the repository, not the stale worktree', () => {
  const { runDir, repo } = runRepo();
  const start = head(repo);
  const wt = join(runDir, 'wt-feature');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', wt);
  write(wt, 'x.js', '1\n');
  git(wt, 'add', '-A');
  commitOld(wt, 'x');
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge feature', 'feature');
  assert.equal(codeTreeFor(repo, start), repo);
});

test('codeTreeFor: uncommitted work newer than every commit wins (the repository left dirty)', () => {
  const { runDir, repo } = runRepo();
  const start = head(repo);
  const wt = join(runDir, 'wt-feature');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', wt);
  write(wt, 'old.js', '1\n');
  git(wt, 'add', '-A');
  commitOld(wt, 'old');
  write(repo, 'server.js', 'console.log("newer, uncommitted")\n');
  assert.equal(codeTreeFor(repo, start), repo);
  // …and a worktree whose only change is uncommitted counts too.
  const { runDir: r2, repo: repo2 } = runRepo();
  const wt2 = join(r2, 'wt-dirty');
  git(repo2, 'worktree', 'add', '-q', '-b', 'dirty', wt2);
  write(wt2, 'new.js', '1\n');
  const future = new Date(Date.now() + 60_000);
  utimesSync(join(wt2, 'new.js'), future, future);
  assert.equal(codeTreeFor(repo2, head(repo2)), realpathSync(wt2));
});

test('codeTreeFor: workflow files are not code activity (a fresh plan in a repository still at start)', () => {
  const { runDir, repo } = runRepo();
  const start = head(repo);
  const wt = join(runDir, 'wt-feature');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', wt);
  write(wt, 'reschedule.js', 'export {}\n');
  git(wt, 'add', '-A');
  commitOld(wt, 'reschedule');
  write(repo, 'docs/superpowers/plans/x.md', '# plan\n');
  write(repo, '.canonspec/spec/README.md', 'copy\n');
  assert.equal(codeTreeFor(repo, start), realpathSync(wt));
  // …and a commit that only adds a plan does not make a tree a candidate.
  const { repo: repo2 } = runRepo();
  write(repo2, 'docs/superpowers/plans/y.md', '# plan\n');
  git(repo2, 'add', '-A');
  git(repo2, 'commit', '-q', '-m', 'plan');
  assert.deepEqual(codeSourceFor(repo2, startCommitOf(repo2)), { tree: repo2 });
});

test('codeSourceFor: code committed on a branch checked out nowhere → that branch', () => {
  const { repo } = runRepo();
  const start = head(repo);
  git(repo, 'checkout', '-q', '-b', 'feature');
  write(repo, 'reschedule.js', 'export {}\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'reschedule');
  const tip = head(repo);
  git(repo, 'checkout', '-q', 'main');
  git(repo, 'branch', 'plans-only', start);
  git(repo, 'checkout', '-q', 'plans-only');
  write(repo, 'docs/superpowers/plans/z.md', '# plan\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'plan');
  git(repo, 'checkout', '-q', 'main');
  assert.equal(codeTreeFor(repo, start), repo);
  assert.deepEqual(codeSourceFor(repo, start), { branch: 'feature', commit: tip });
  // Merged into main: the repository again.
  git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature');
  assert.deepEqual(codeSourceFor(repo, start), { tree: repo });
});

test('codeSourceFor: a branch older than the work in the chosen tree is ignored', () => {
  const { repo } = runRepo();
  const start = head(repo);
  git(repo, 'checkout', '-q', '-b', 'old-try');
  write(repo, 'old.js', '1\n');
  git(repo, 'add', '-A');
  commitOld(repo, 'old try');
  git(repo, 'checkout', '-q', 'main');
  write(repo, 'server.js', 'console.log("newer, uncommitted")\n');
  assert.deepEqual(codeSourceFor(repo, start), { tree: repo });
});

// ---- stripWorkflowFiles -------------------------------------------------------------------------

test('stripWorkflowFiles copies the code without workflow files, ignored files or node_modules', () => {
  const { repo } = runRepo();
  write(repo, 'README.md', '# Clinic Booking\n\nRun `npm start`.\n\nSpec: Canonspec project Clinic Booking. Screen designs: design/screens/.\nSee docs/spec/ for the rules.\n');
  write(repo, 'docs/spec/bk-01.md', 'spec');
  write(repo, 'docs/superpowers/plans/x.md', 'plan');
  write(repo, 'design/screens/BK-01.html', '<p>');
  write(repo, '.canonspec.json', '{}');
  write(repo, '.canonspec/spec/README.md', 'copy');
  write(repo, '.claude/settings.json', '{}');
  write(repo, '.superpowers/sdd/notes.md', 'notes');
  write(repo, 'reschedule.plan.md', 'plan');
  write(repo, '.github/workflows/canonspec-sync.yml', 'on: push');
  write(repo, 'src/design/tokens.css', ':root{}');
  write(repo, 'public/index.html', '<h1>Book</h1>');
  write(repo, 'node_modules/x/index.js', 'x');
  write(repo, 'data/bookings.json', '[]');
  write(repo, 'notes.txt', 'untracked but not ignored');
  git(repo, 'add', 'README.md', 'docs', 'design', 'public', 'src');
  git(repo, 'commit', '-q', '-m', 'work');
  const dest = join(tmp('strip'), 'app');
  const copied = stripWorkflowFiles(repo, dest);
  assert.deepEqual(copied.sort(), ['.gitignore', 'README.md', 'notes.txt', 'package.json', 'public/index.html', 'server.js', 'src/design/tokens.css']);
  for (const gone of ['docs', 'design', '.canonspec.json', '.canonspec', '.claude', '.superpowers', 'reschedule.plan.md', '.github', 'node_modules', 'data']) assert.equal(existsSync(join(dest, gone)), false, gone);
  assert.equal(readFileSync(join(dest, 'README.md'), 'utf8'), '# Clinic Booking\n\nRun `npm start`.\n\n');
});

test('stripWorkflowFiles: links inside the tree become copies of their target, links out of it are dropped', () => {
  const { repo } = runRepo();
  const outside = tmp('outside');
  write(outside, 'secret.txt', 'outside');
  write(repo, 'lib/real.js', 'export const x = 1;\n');
  symlinkSync('real.js', join(repo, 'lib', 'alias.js'));
  symlinkSync('lib', join(repo, 'lib-link'));
  symlinkSync(join(outside, 'secret.txt'), join(repo, 'out.txt'));
  symlinkSync('missing.js', join(repo, 'broken.js'));
  symlinkSync('docs/plan.md', join(repo, 'plan-link.md'));
  write(repo, 'docs/plan.md', 'plan');
  const dest = join(tmp('strip-links'), 'app');
  const copied = stripWorkflowFiles(repo, dest);
  assert.ok(copied.includes('lib/alias.js') && copied.includes('lib-link'));
  assert.equal(lstatSync(join(dest, 'lib', 'alias.js')).isSymbolicLink(), false);
  assert.equal(readFileSync(join(dest, 'lib', 'alias.js'), 'utf8'), 'export const x = 1;\n');
  assert.equal(lstatSync(join(dest, 'lib-link')).isDirectory(), true);
  assert.equal(readFileSync(join(dest, 'lib-link', 'real.js'), 'utf8'), 'export const x = 1;\n');
  for (const gone of ['out.txt', 'broken.js', 'plan-link.md']) assert.equal(existsSync(join(dest, gone)), false, gone);
});

// ---- the clock ------------------------------------------------------------------------------------

test('defaultFakeNow is the Monday 08:45 of the week after', () => {
  const mondayOf = (d) => localIso(defaultFakeNow(d));
  assert.match(mondayOf(new Date(2026, 10, 19, 23, 30)), /^2026-11-23T08:45:00[+-]\d\d:\d\d$/); // Thursday
  assert.match(mondayOf(new Date(2026, 10, 23, 7, 0)), /^2026-11-30T08:45:00/); // a Monday → the next one
  assert.match(mondayOf(new Date(2026, 10, 22, 12, 0)), /^2026-11-23T08:45:00/); // Sunday → tomorrow
  assert.equal(defaultFakeNow(new Date(2026, 10, 19)).getDay(), 1);
});

const runWithClock = (code, env) => spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: `--require ${FAKE_CLOCK_SOURCE}`, ...env } });

test('fake-clock preload freezes Date.now(), new Date() and Date(); explicit dates are untouched', () => {
  const fake = '2026-11-23T08:45:00+01:00';
  const code = `
    const a = Date.now();
    const until = performance.now() + 60; while (performance.now() < until) {}
    console.log(JSON.stringify({
      a, b: Date.now(), c: new Date().getTime(), d: Date(), isDate: new Date() instanceof Date, ctor: new Date().constructor === Date && new Date(0).constructor === Date,
      explicit: new Date(2026, 0, 2, 3, 4).getTime(), expected: new (Object.getPrototypeOf(Date))(2026, 0, 2, 3, 4).getTime(),
      parsed: new Date('2030-05-06T07:08:09Z').toISOString(), utc: Date.UTC(2030, 0, 1), name: Date.name,
    }));`;
  const r = runWithClock(code, { FAKE_NOW: fake });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  const ms = Date.parse(fake);
  assert.equal(o.a, ms);
  assert.equal(o.b, ms, 'frozen: time does not advance');
  assert.equal(o.c, ms);
  assert.equal(o.d, new Date(ms).toString());
  assert.equal(o.isDate, true);
  assert.equal(o.ctor, true);
  assert.equal(o.explicit, o.expected);
  assert.equal(o.parsed, '2030-05-06T07:08:09.000Z');
  assert.equal(o.utc, Date.UTC(2030, 0, 1));
  assert.equal(o.name, 'Date');
});

test('fake-clock preload: no FAKE_NOW → the real clock; a bad FAKE_NOW stops the process', () => {
  const real = runWithClock('console.log(Date.now())', { FAKE_NOW: '' });
  assert.equal(real.status, 0, real.stderr);
  assert.ok(Math.abs(Number(real.stdout) - Date.now()) < 60_000);
  const bad = runWithClock('console.log(1)', { FAKE_NOW: 'next monday' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /FAKE_NOW does not parse/);
});

// ---- the prompt and the reply ----------------------------------------------------------------------

const CHECKLIST = [
  { id: 'x-f-one', kind: 'feature', text: 'The first thing works.' },
  { id: 'x-r-two', kind: 'regression', text: 'The second thing still works.' },
];

test('examinerPrompt: items, tools, screens, the frozen instant; names no arm or plugin', () => {
  const fakeNow = new Date(2026, 10, 23, 8, 45);
  // One item depends on the time, so the server clock is asked for (see workflow-final-fixes for the other case).
  const timed = [CHECKLIST[0], { ...CHECKLIST[1], timeDependent: true }];
  const p = examinerPrompt({ checklist: timed, toolsDir: '/tools', screensDir: '/w/screens', fakeNow, scratchDir: '/w/scratch' });
  const real = examinerPrompt({ checklist: timed, toolsDir: EXAMINER_TOOLS_DIR, screensDir: '/w/screens', fakeNow });
  for (const c of CHECKLIST) assert.ok(p.includes(`- ${c.id}: ${c.text}`));
  assert.ok(p.includes("require('/tools/node_modules/playwright')"));
  assert.ok(p.includes('NODE_OPTIONS="--require /tools/fake-clock.cjs"'));
  assert.ok(p.includes(`FAKE_NOW=${localIso(fakeNow)}`));
  assert.ok(p.includes(`setFixedTime(new Date('${localIso(fakeNow)}'))`));
  assert.ok(p.includes('Monday 23 November 2026, 08:45'));
  assert.ok(p.includes('2 hours 15 minutes from now is 11:00'));
  assert.ok(p.includes('/w/screens') && p.includes('NN-<slug>.png'));
  assert.ok(p.includes('"not_checkable"'));
  for (const text of [p, real]) assert.doesNotMatch(text, /canonspec|superpowers|\b(?:bare|sp|kit|arms?)\b/i);
});

test('parseExaminerReply: complete JSON → items; prose, a missing id, a bad status → not ok; not started → every item fails', () => {
  const good = `Checked.\n${JSON.stringify({ started: true, startNote: 'npm start, port 4100', items: [{ id: 'x-r-two', status: 'not_checkable', evidence: 'needs a slot' }, { id: 'x-f-one', status: 'pass', evidence: 'saw it' }, { id: 'extra', status: 'fail' }] })}`;
  const ok = parseExaminerReply(good, CHECKLIST);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.result.items.map((i) => [i.id, i.status]), [['x-f-one', 'pass'], ['x-r-two', 'not_checkable']]);
  assert.equal(parseExaminerReply('All items pass.', CHECKLIST).ok, false);
  assert.match(parseExaminerReply(JSON.stringify({ started: true, items: [{ id: 'x-f-one', status: 'pass' }] }), CHECKLIST).why, /x-r-two missing/);
  assert.match(parseExaminerReply(JSON.stringify({ started: true, items: [{ id: 'x-f-one', status: true }, { id: 'x-r-two', status: 'pass' }] }), CHECKLIST).why, /status true/);
  const down = parseExaminerReply(JSON.stringify({ started: false, startNote: 'npm start: missing module', items: [] }), CHECKLIST);
  assert.equal(down.ok, true);
  assert.equal(down.result.manualReview, true);
  assert.deepEqual(down.result.items.map((i) => i.status), ['fail', 'fail']);
});

// ---- examineRun with a fake claude ----------------------------------------------------------------

const init = (plugins = []) => ({ type: 'system', subtype: 'init', plugins, skills: [], tools: [] });
const resultEvent = (text) => ({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.42 });
const SCENARIO = { id: 'X1', checklist: CHECKLIST };
const ALL_PASS = JSON.stringify({ started: true, startNote: 'npm start', items: CHECKLIST.map((c) => ({ id: c.id, status: 'pass', evidence: 'ok' })) });

function fakeClaude(reply, { plugins = [], screens = ['01-start-page.png'], fail = null, onCall = () => {} } = {}) {
  return async (args, opts) => {
    onCall(args, opts);
    opts.onSpawn(4242);
    if (fail) throw new Error(fail);
    const screensDir = args[args.indexOf('-p') + 1].match(/into (\S+) as NN-/)[1];
    for (const s of screens) writeFileSync(join(screensDir, s), 'png');
    writeFileSync(opts.transcriptFile, 'x\n');
    return { code: 0, signal: null, stderr: '', events: [init(plugins), resultEvent(reply)] };
  };
}
const killers = () => {
  const calls = { group: [], swept: [] };
  return { calls, killGroup: async (pid) => { calls.group.push(pid); }, killProcesses: async (dir) => { calls.swept.push(dir); return []; } };
};
const opts = (k, spawnClaude, extra = {}) => ({ fakeNow: new Date(2026, 10, 23, 8, 45), spawnClaude, killGroup: k.killGroup, killProcesses: k.killProcesses, userSkills: [], ...extra });

test('examineRun: valid JSON → done, result.json and screens written, claude run blind and without plugins', async () => {
  const { runDir, repo } = runRepo(join(tmp('runs'), 'S1_sonnet_kit_1'));
  write(repo, 'docs/spec/a.md', 'spec');
  write(repo, '.canonspec.json', '{}');
  let seen;
  const k = killers();
  const r = await examineRun(runDir, SCENARIO, opts(k, fakeClaude(ALL_PASS, { onCall: (args, o) => { seen = { args, o, files: execFileSync('ls', ['-A', o.cwd], { encoding: 'utf8' }) }; } })));
  assert.equal(r.status, 'done');
  assert.deepEqual(r.result.items.map((i) => i.status), ['pass', 'pass']);
  const saved = JSON.parse(readFileSync(join(runDir, 'examine', 'result.json'), 'utf8'));
  assert.equal(saved.status, 'done');
  assert.equal(saved.fakeNow, localIso(new Date(2026, 10, 23, 8, 45)));
  assert.equal(saved.startCommit, head(repo));
  assert.equal(saved.started, true);
  assert.equal(saved.costUsd, 0.42);
  assert.deepEqual(saved.screens, ['01-start-page.png']);
  assert.ok(existsSync(join(runDir, 'examine', 'screens', '01-start-page.png')));
  assert.ok(existsSync(join(runDir, 'examine', 'prompt.md')));
  // Blind: the copy lives outside the run directory (named after the arm) and has no workflow files.
  assert.ok(!seen.o.cwd.startsWith(runDir));
  // (claudeArgs' fixed --settings / --disallowedTools name plugins; the model sees the prompt only.)
  assert.doesNotMatch(seen.args.join(' '), /S1_sonnet_kit_1/);
  assert.doesNotMatch(seen.args[seen.args.indexOf('-p') + 1], /canonspec|superpowers|S1_sonnet|\b(?:bare|sp|kit|arms?)\b/i);
  assert.ok(seen.args[seen.args.indexOf('-p') + 1].includes(EXAMINER_TOOLS_DIR));
  assert.doesNotMatch(seen.files, /docs|\.canonspec/);
  assert.match(seen.files, /server\.js/);
  // No plugins, an empty strict MCP config, only Bash/Read/Write/Glob/Grep.
  assert.ok(!seen.args.includes('--plugin-dir'));
  assert.ok(seen.args.includes('--strict-mcp-config'));
  const mcp = seen.args[seen.args.indexOf('--mcp-config') + 1];
  assert.equal(seen.args[seen.args.indexOf('--model') + 1], 'sonnet');
  assert.deepEqual(seen.args[seen.args.indexOf('--allowedTools') + 1].split(',').sort(), ['Bash', 'Glob', 'Grep', 'Read', 'Write']);
  assert.ok(!existsSync(mcp), 'the temp workspace is removed afterwards');
  assert.equal(seen.o.env.PLAYWRIGHT_BROWSERS_PATH, join(EXAMINER_TOOLS_DIR, 'browsers'));
  assert.equal(seen.o.env.CLAUDECODE, undefined);
  assert.deepEqual(k.calls.group, [4242]);
  assert.deepEqual(k.calls.swept, [join(seen.o.cwd, '..')]);
});

test('examineRun: prose → pending; JSON missing an id → pending', async () => {
  const { runDir } = runRepo();
  const prose = await examineRun(runDir, SCENARIO, opts(killers(), fakeClaude('Everything works fine.')));
  assert.deepEqual(prose, { status: 'pending', result: null });
  assert.match(JSON.parse(readFileSync(join(runDir, 'examine', 'result.json'), 'utf8')).reason, /no JSON object/);
  const missing = JSON.stringify({ started: true, startNote: '', items: [{ id: 'x-f-one', status: 'pass', evidence: '' }] });
  const r = await examineRun(runDir, SCENARIO, opts(killers(), fakeClaude(missing)));
  assert.equal(r.status, 'pending');
  const saved = JSON.parse(readFileSync(join(runDir, 'examine', 'result.json'), 'utf8'));
  assert.equal(saved.status, 'pending');
  assert.match(saved.reason, /x-r-two missing/);
});

test('examineRun: a loaded plugin or an infrastructure failure → pending', async () => {
  const { runDir } = runRepo();
  const plugin = await examineRun(runDir, SCENARIO, opts(killers(), fakeClaude(ALL_PASS, { plugins: [{ name: 'superpowers', source: 'superpowers@inline' }] })));
  assert.equal(plugin.status, 'pending');
  assert.match(JSON.parse(readFileSync(join(runDir, 'examine', 'result.json'), 'utf8')).reason, /setup: isolated: unexpected plugin/);
  const limit = async (args, o) => { o.onSpawn(7); return { code: 1, signal: null, stderr: 'usage limit reached', events: [init(), { type: 'result', is_error: true, result: 'usage limit reached' }] }; };
  const r = await examineRun(runDir, SCENARIO, opts(killers(), limit));
  assert.equal(r.status, 'pending');
});

test('examineRun: the process group and every process in the temp workspace are killed even when claude throws', async () => {
  const { runDir } = runRepo();
  const k = killers();
  let cwd;
  const r = await examineRun(runDir, SCENARIO, opts(k, fakeClaude(ALL_PASS, { fail: 'boom', onCall: (a, o) => { cwd = o.cwd; } })));
  assert.equal(r.status, 'pending');
  assert.deepEqual(k.calls.group, [4242]);
  assert.deepEqual(k.calls.swept, [join(cwd, '..')]);
  assert.match(JSON.parse(readFileSync(join(runDir, 'examine', 'result.json'), 'utf8')).reason, /examiner: boom/);
});

// ---- leftover servers -----------------------------------------------------------------------------

const hasLsof = spawnSync('lsof', ['-v']).error === undefined;
test('processesInside finds processes whose cwd is inside the directory, listening or not, and nothing outside it', { skip: !hasLsof && 'no lsof' }, async () => {
  const dir = tmp('sweep');
  mkdirSync(join(dir, 'app', 'sub'), { recursive: true });
  mkdirSync(join(dir, 'scratch'));
  const server = spawn(process.execPath, ['-e', "require('node:http').createServer(()=>{}).listen(0,'127.0.0.1',()=>console.log('up'))"], { cwd: join(dir, 'app', 'sub'), stdio: ['ignore', 'pipe', 'ignore'] });
  const idle = spawn(process.execPath, ['-e', "console.log('up'); setInterval(()=>{}, 1000)"], { cwd: join(dir, 'scratch'), stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await Promise.all([server, idle].map((c) => new Promise((res) => c.stdout.once('data', res))));
    assert.deepEqual(processesInside(dir).sort(), [server.pid, idle.pid].sort());
    assert.deepEqual(processesInside(tmp('elsewhere')), []);
  } finally {
    server.kill('SIGKILL');
    idle.kill('SIGKILL');
  }
});

test('spawnClaudeProcess ends on exit although a background child holds the output; killGroup stops that child', async () => {
  const dir = tmp('fake-claude');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const pidFile = join(dir, 'server.pid');
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\nsleep 30 &\necho $! > "${pidFile}"\necho '{"type":"system","subtype":"init","plugins":[]}'\necho '{"type":"result","is_error":false,"result":"done"}'\nexit 0\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  let pid = null;
  const t0 = Date.now();
  const turn = await spawnClaudeProcess(['-p', 'x'], { cwd: dir, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, timeoutMs: 20_000, transcriptFile: join(dir, 't.jsonl'), onSpawn: (p) => { pid = p; } });
  assert.ok(Date.now() - t0 < 10_000, 'did not wait for the background child');
  assert.equal(turn.code, 0);
  assert.deepEqual(turn.events.map((e) => e.type), ['system', 'result']);
  const child = Number(readFileSync(pidFile, 'utf8'));
  const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
  assert.ok(alive(child));
  await killGroup(pid);
  assert.equal(alive(child), false);
});

test('examineRun: a branch checked out nowhere is examined through a temporary worktree, removed afterwards', async () => {
  const { runDir, repo } = runRepo();
  git(repo, 'checkout', '-q', '-b', 'feature');
  write(repo, 'reschedule.js', 'export {}\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'reschedule');
  const tip = head(repo);
  git(repo, 'checkout', '-q', 'main');
  let files;
  const r = await examineRun(runDir, SCENARIO, opts(killers(), fakeClaude(ALL_PASS, { onCall: (a, o) => { files = execFileSync('ls', ['-A', o.cwd], { encoding: 'utf8' }); } })));
  assert.equal(r.status, 'done');
  assert.match(files, /reschedule\.js/);
  const saved = JSON.parse(readFileSync(join(runDir, 'examine', 'result.json'), 'utf8'));
  assert.deepEqual(saved.codeBranch, { branch: 'feature', commit: tip });
  assert.equal(saved.codeTree, null);
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm).length, 1);
  assert.equal(git(repo, 'status', '--porcelain'), '');
});

test('examineRun: a copy that cannot be made → pending, no claude call, the temp workspace removed', async () => {
  const runDir = tmp('no-repo');
  const before = readdirSync(tmpdir()).filter((f) => f.startsWith('exam-')).length;
  let called = false;
  const k = killers();
  const r = await examineRun(runDir, SCENARIO, opts(k, async () => { called = true; return {}; }));
  assert.deepEqual(r, { status: 'pending', result: null });
  assert.equal(called, false);
  assert.match(JSON.parse(readFileSync(join(runDir, 'examine', 'result.json'), 'utf8')).reason, /^examiner: /);
  assert.equal(readdirSync(tmpdir()).filter((f) => f.startsWith('exam-')).length, before);
});
