// Multi-session benchmark, newcomer test (evals/workflow/judges-multi.mjs). Temp folders and a fake claude.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { newcomerCopy, newcomerPrompt, prepareNewcomerGrade, runNewcomer } from '../evals/workflow/judges-multi.mjs';
import { snapshotRepo } from '../evals/lifecycle/run.mjs';
import { loadScenarios } from '../evals/workflow/run.mjs';

const made = [];
const tmp = (name) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `cs-wf-nc-${name}-`))); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const M1 = loadScenarios().find((s) => s.id.startsWith('M1'));
const Q = M1.newcomer.questions;

function fakeRun() {
  const runDir = join(tmp('run'), 'kit-M1-r1');
  const repo = join(runDir, 'repo');
  mkdirSync(repo, { recursive: true });
  put(join(repo, 'README.md'), '# Trip split\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  git(repo, 'commit', '-q', '-m', 'start', '--allow-empty');
  snapshotRepo(repo, join(runDir, 'phase-0'));
  put(join(repo, 'src/app.js'), 'console.log("Canonspec");\n');
  put(join(repo, 'package.json'), '{"name":"canonspec-x"}\n');
  put(join(repo, 'docs/spec/a.md'), '# A\nMade with Canonspec and superpowers:brainstorming.\n');
  put(join(repo, 'CLAUDE.md'), '# Rules\nUse the CANONSPEC workflow.\n');
  put(join(repo, 'README.md'), '# Trip split\nBuilt with canonspec. See docs/spec/a.md.\n');
  put(join(repo, 'design/x.html'), '<html><body><p data-spec-id="s1">Hi canonspec</p></body></html>\n');
  snapshotRepo(repo, join(runDir, 'phase-1'));
  put(join(runDir, 'spec-export-start', 'x.md'), 'x\n');
  put(join(runDir, 'spec-export', 'b.md'), '# B\nrule\n');
  return runDir;
}
const walk = (root) => {
  const out = [];
  const rec = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) rec(p); else out.push(relative(root, p).split(sep).join('/')); } };
  rec(root);
  return out.sort();
};

test('newcomerCopy: documents, README and designs only, nothing that names the tooling', () => {
  const runDir = fakeRun();
  const dest = tmp('dest');
  const { files } = newcomerCopy(runDir, 'kit', dest);
  const on = walk(dest);
  assert.deepEqual(on, files.slice().sort());
  for (const p of ['docs/spec/a.md', 'docs/spec/b.md', 'CLAUDE.md', 'README.md', 'design/x.html']) assert.ok(on.includes(p), p);
  assert.ok(!on.some((p) => p.startsWith('src/')));
  assert.ok(on.every((p) => /\.md$/.test(p) || /^design\/[^/]+\.html$/.test(p)), on.join());
  for (const p of on) {
    const t = readFileSync(join(dest, p), 'utf8');
    assert.doesNotMatch(t, /canonspec|superpowers|data-spec-id/i, p);
  }
  assert.match(readFileSync(join(dest, 'design/x.html'), 'utf8'), /Hi/);
});

test('newcomerPrompt: the rules and the reply shape', () => {
  const p = newcomerPrompt(Q);
  assert.match(p, /the documents don't say/);
  for (const q of Q) assert.ok(p.includes(`${q.id}:`) && p.includes(q.q), q.id);
  assert.ok(!p.includes(Q[0].key));
  assert.match(p, /"n1"/);
});

const init = (plugins = []) => ({ type: 'system', subtype: 'init', plugins, skills: [], tools: [] });
const result = (text) => ({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.25 });
const fakeClaude = (reply, { plugins = [], seen = {} } = {}) => async (args, o) => {
  seen.args = args; seen.cwd = o.cwd; seen.timeoutMs = o.timeoutMs; seen.listing = walk(o.cwd);
  o.onSpawn?.(4242);
  const events = [init(plugins), result(typeof reply === 'string' ? reply : JSON.stringify(reply))];
  writeFileSync(o.transcriptFile, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return { code: 0, signal: null, stderr: '', events };
};
const allAnswers = () => Object.fromEntries(Q.map((q) => [q.id, `answer ${q.id}`]));
const deps = (spawnClaude, extra = {}) => ({ spawnClaude, killGroup: async () => {}, killProcesses: async () => {}, userSkills: [], ...extra });

test('runNewcomer: a full reply writes the answers; claude gets only Read/Glob/Grep, no plugin, a temp copy that is removed', async () => {
  const runDir = fakeRun();
  const seen = {};
  const r = await runNewcomer(runDir, 'kit', M1, deps(fakeClaude(`Here you go:\n${JSON.stringify(allAnswers())}`, { seen })));
  assert.equal(r.status, 'done');
  assert.equal(r.costUsd, 0.25);
  assert.deepEqual(JSON.parse(readFileSync(join(runDir, 'judge/newcomer-answers.json'), 'utf8')), allAnswers());
  assert.ok(existsSync(join(runDir, 'judge/newcomer-prompt.md')));
  assert.ok(existsSync(join(runDir, 'judge/newcomer-transcript.jsonl')));
  const a = seen.args;
  assert.equal(a[a.indexOf('--allowedTools') + 1], 'Read,Glob,Grep');
  assert.ok(!a.includes('--plugin-dir'));
  assert.equal(a[a.indexOf('--setting-sources') + 1], 'project,local');
  assert.ok(a.includes('--strict-mcp-config'));
  assert.equal(a[a.indexOf('--model') + 1], 'sonnet');
  for (const t of ['Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'Skill', 'TodoWrite', 'NotebookEdit']) assert.ok(a[a.indexOf('--disallowedTools') + 1].split(',').includes(t), t);
  assert.equal(seen.timeoutMs, 15 * 60 * 1000);
  assert.ok(seen.cwd.startsWith(realpathSync(tmpdir())));
  assert.ok(!existsSync(seen.cwd), 'copy removed');
  assert.ok(seen.listing.includes('docs/spec/b.md'));
});

test('runNewcomer: pending (no answers file) for a non-JSON reply, a missing id, a plugin in init and a failed run', async () => {
  const cases = [
    ['not json', fakeClaude('I cannot say.'), /JSON/],
    ['missing id', fakeClaude({ ...allAnswers(), n12: undefined }), /n12/],
    ['non-string', fakeClaude({ ...allAnswers(), n3: 5 }), /n3/],
    ['plugin', fakeClaude(allAnswers(), { plugins: [{ name: 'x', source: 'superpowers@marketplace' }] }), /isolated|plugin/],
    ['infra', async () => ({ code: -1, signal: null, stderr: 'spawn error: ENOENT', events: [] }), /could not be started/],
  ];
  for (const [name, spawnClaude, why] of cases) {
    const runDir = fakeRun();
    const r = await runNewcomer(runDir, 'kit', M1, deps(spawnClaude));
    assert.equal(r.status, 'pending', name);
    assert.match(r.reason, why, name);
    assert.ok(!existsSync(join(runDir, 'judge/newcomer-answers.json')), name);
    assert.ok(existsSync(join(runDir, 'judge/newcomer-prompt.md')), name);
  }
});

test('prepareNewcomerGrade: pending without answers; with them, a prompt of questions, keys and answers; check and score', async () => {
  const runDir = fakeRun();
  assert.equal(prepareNewcomerGrade(runDir, M1).result.status, 'pending');
  await runNewcomer(runDir, 'kit', M1, deps(fakeClaude(allAnswers())));
  const g = prepareNewcomerGrade(runDir, M1);
  assert.match(g.key, /^newcomer\n[0-9a-f]{40}$/);
  const prompt = g.prompt();
  for (const q of Q) { assert.ok(prompt.includes(q.q) && prompt.includes(q.key) && prompt.includes(`answer ${q.id}`), q.id); }
  for (const w of ['correct', 'wrong', 'dont_know']) assert.ok(prompt.includes(w));
  assert.match(prompt, /contradict/);
  const grades = Object.fromEntries(Q.map((q, i) => [q.id, { grade: ['correct', 'wrong', 'dont_know'][i % 3], why: 'w' }]));
  assert.equal(g.check({ grades }), null);
  assert.match(g.check({ grades: { ...grades, n2: { grade: 'partial', why: '' } } }), /n2/);
  assert.match(g.check({ grades: { ...grades, n4: undefined } }), /n4/);
  assert.ok(g.check({}));
  const s = g.score({ grades });
  assert.equal(s.correct + s.wrong + s.dontKnow, 12);
  assert.equal(s.grades.n1, 'correct');
  assert.equal(s.dontKnow, 4);
});
