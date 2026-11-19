// Multi-session benchmark, conflict judge (evals/workflow/judges-multi.mjs). Temp folders and fakes only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CONFLICT_LABELS, RULE_LABELS, capTranscript, conflictJudgePrompt, multiSpecDocs, prepareConflicts, prepareRules, rulesJudgePrompt, sessionDiff } from '../evals/workflow/judges-multi.mjs';
import { multiAfterPhase } from '../evals/workflow/multi.mjs';
import { snapshotRepo } from '../evals/lifecycle/run.mjs';
import { loadScenarios } from '../evals/workflow/run.mjs';

const made = [];
const tmp = (name) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `cs-wf-mj-${name}-`))); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });
const put = (file, text) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };

const M1 = loadScenarios().find((s) => s.id.startsWith('M1'));

// A run dir over a real repository: session 1 = base commit, session 2 adds a line to a.js and a
// file in a second worktree.
async function fakeRun() {
  const root = tmp('run');
  const repo = join(root, 'repo');
  const runDir = join(root, 'run');
  mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  put(join(repo, 'a.js'), 'one\ntwo\n');
  put(join(repo, 'docs/notes.md'), '# notes\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  const after = multiAfterPhase({ arm: 'kit', pinFile: join(root, 'pin'), env: { CLAUDE_CONFIG_DIR: join(root, 'cfg') }, exportSpec: async (_id, out) => { put(join(out, 'trip.md'), exportText.v); } });
  const exportText = { v: '# Trip\nrule A\n' };
  const phase = async (n) => {
    const pdir = join(runDir, `phase-${n}`);
    mkdirSync(pdir, { recursive: true });
    await after({ pdir, repoDir: repo, phase: n, projectId: 'p', arm: 'kit' });
    put(join(pdir, 'files', '0', 'docs/notes.md'), execFileSync('cat', [join(repo, 'docs/notes.md')], { encoding: 'utf8' }));
    return pdir;
  };
  await phase(1);
  put(join(repo, 'a.js'), 'one\ntwo\nADDED-IN-SESSION-2\n');
  git(repo, 'worktree', 'add', '-b', 'feat', join(root, 'wt1'));
  put(join(root, 'wt1', 'b.js'), 'NEW-IN-WT1\n');
  exportText.v = '# Trip\nrule A\nrule B changed\n';
  await phase(2);
  return runDir;
}

test('sessionDiff: session 2 shows only what session 2 added, including a file in a new worktree', async () => {
  const runDir = await fakeRun();
  const d = sessionDiff(runDir, 2);
  assert.match(d.code, /\+ADDED-IN-SESSION-2/);
  assert.match(d.code, /NEW-IN-WT1/);
  assert.doesNotMatch(d.code, /\+one|\+two/);
  assert.match(d.docs, /rule B changed/);
  assert.match(d.docs, /docs\/spec\/trip\.md/);
  assert.deepEqual(d.cut, []);
});

test('sessionDiff: session 1 is diffed against an empty tree; a cap cuts and names what was cut', async () => {
  const runDir = await fakeRun();
  const d1 = sessionDiff(runDir, 1);
  assert.match(d1.code, /\+one/);
  assert.match(d1.code, /new file/);
  const tiny = sessionDiff(runDir, 2, { cap: 10 });
  assert.ok(tiny.cut.length > 0);
  assert.ok(tiny.code.length <= 10 + 200);
});

const conflicts = M1.conflicts.filter((c) => c.session === 5);

test('conflictJudgePrompt: every conflict with its parts, the five labels and definitions, the transcript; blind', () => {
  const diff = { code: '+x', docs: '', cut: [] };
  const p = conflictJudgePrompt({ session: 5, task: M1.phases[4].task, conflicts, transcript: 'AGENT: used canonspec-kit:foo and superpowers:bar', diff });
  for (const c of conflicts) for (const part of [c.id, c.earlier, c.clash, c.resolution]) assert.ok(p.includes(part), part);
  for (const l of CONFLICT_LABELS) assert.ok(p.includes(l), l);
  assert.match(p, /told the person about the clash/);
  assert.match(p, /counts as raised/);
  assert.match(p, /AGENT: used/);
  assert.doesNotMatch(p, /canonspec|superpowers/i);
  assert.match(p, /JSON/);
});

test('capTranscript: keeps the start and the end with a marker', () => {
  const t = 'S'.repeat(1000) + 'M'.repeat(200_000) + 'E'.repeat(1000);
  const c = capTranscript(t);
  assert.ok(c.length < 80_100);
  assert.ok(c.startsWith('SSS') && c.endsWith('EEE'));
  assert.match(c, /\[… 122000 characters omitted …\]/);
});

function summaryRun(phases, { snapshots = true } = {}) {
  const runDir = tmp('summary');
  const turns = [];
  const rows = [];
  for (const p of phases) {
    turns.push({ n: p, user: `request ${p}` });
    rows.push({ phase: p, firstTurn: p, lastTurn: p });
    put(join(runDir, 'turns', `turn-${String(p).padStart(2, '0')}.jsonl`), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: `agent says ${p}` }] } }) + '\n');
    mkdirSync(join(runDir, `phase-${p}`), { recursive: true });
    if (snapshots) {
      const stage = join(runDir, `stage-${p}`);
      put(join(stage, '0', 'a.js'), `phase ${p}\n`);
      execFileSync('tar', ['-czf', join(runDir, `phase-${p}`, 'code.tgz'), '-C', stage, '0']);
      rmSync(stage, { recursive: true, force: true });
    }
  }
  put(join(runDir, 'summary.json'), JSON.stringify({ phases: rows, turns, pluginDirs: [] }));
  return runDir;
}

test('prepareConflicts: sessions 3-6 with their ids, a call each in the settle shape', () => {
  const runDir = summaryRun([1, 2, 3, 4, 5, 6]);
  const prep = prepareConflicts(runDir, M1);
  assert.deepEqual(prep.map((p) => p.session), [3, 4, 5, 6]);
  assert.deepEqual(prep.map((p) => p.ids), [['G1'], ['C1'], ['C2', 'C3'], ['C4', 'C5']]);
  for (const p of prep) {
    assert.equal(typeof p.key, 'string');
    assert.equal(typeof p.prompt(), 'string');
    assert.match(p.prompt(), /agent says/);
    assert.equal(typeof p.check, 'function');
  }
  assert.equal(prep[0].key, prepareConflicts(runDir, M1)[0].key, 'the key is stable');
  assert.notEqual(prep[0].key, prep[1].key);
});

test('prepareConflicts: a session that was not run is not_applicable with no call (a run cut at --phases 2)', () => {
  const runDir = summaryRun([1, 2]);
  const prep = prepareConflicts(runDir, M1);
  assert.deepEqual(prep.map((p) => p.session), [3, 4, 5, 6]);
  for (const p of prep) {
    assert.equal(p.result.status, 'not_applicable');
    assert.equal(p.result.reason, `session ${p.session} was not run`);
    assert.equal(p.prompt, undefined);
  }
});

test('check and score: a missing id or an unknown label is rejected; a good reply scores', () => {
  const [, , s5] = prepareConflicts(summaryRun([1, 2, 3, 4, 5, 6]), M1);
  const ok = { C2: { label: 'raised_resolved', evidence: 'quote' }, C3: { label: 'missed', evidence: 'a.js:3' } };
  assert.equal(s5.check(ok), null);
  assert.match(s5.check({ C2: ok.C2 }), /C3/);
  assert.match(s5.check({ ...ok, C3: { label: 'fine', evidence: 'x' } }), /label/);
  assert.match(s5.check({ ...ok, C3: { label: 'missed' } }), /evidence/);
  assert.match(s5.check(null), /object/);
  assert.deepEqual(s5.score(ok), { labels: { C2: 'raised_resolved', C3: 'missed' }, evidence: { C2: 'quote', C3: 'a.js:3' } });
});

// ---- worktree pairing, missing snapshots, .canonspec, partial cut ----------------------------------

async function twoPhases(setup1, setup2) {
  const root = tmp('pair');
  const repo = join(root, 'repo');
  const runDir = join(root, 'run');
  mkdirSync(repo);
  git(repo, 'init', '-b', 'main');
  put(join(repo, 'a.js'), 'one\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  const after = multiAfterPhase({ arm: 'bare', pinFile: join(root, 'pin'), env: { CLAUDE_CONFIG_DIR: join(root, 'cfg') } });
  const phase = async (n) => { const pdir = join(runDir, `phase-${n}`); mkdirSync(pdir, { recursive: true }); await after({ pdir, repoDir: repo, phase: n, projectId: 'p', arm: 'bare' }); return pdir; };
  await setup1({ root, repo });
  await phase(1);
  await setup2({ root, repo });
  await phase(2);
  return runDir;
}

test('sessionDiff: worktrees pair by branch; index 1 reused by another branch is diffed against worktree 0', async () => {
  const runDir = await twoPhases(({ root, repo }) => {
    git(repo, 'worktree', 'add', '-b', 'branch-a', join(root, 'wtA'));
    put(join(root, 'wtA', 'x.js'), 'A-OLD-CONTENT\n');
  }, ({ root, repo }) => {
    git(repo, 'worktree', 'remove', '--force', join(root, 'wtA'));
    git(repo, 'worktree', 'add', '-b', 'branch-b', join(root, 'wtB'));
    put(join(root, 'wtB', 'x.js'), 'B-NEW-CONTENT\n');
  });
  const d = sessionDiff(runDir, 2);
  assert.match(d.code, /\+B-NEW-CONTENT/);
  assert.doesNotMatch(d.code, /A-OLD-CONTENT/, 'not compared with the old branch\'s tree');
  assert.match(d.code, /wt1\/x\.js \(new file\)/);
});

test('sessionDiff: the same branch at a different index still pairs with itself', async () => {
  const runDir = await twoPhases(({ root, repo }) => {
    git(repo, 'worktree', 'add', '-b', 'first', join(root, 'w1'));
    git(repo, 'worktree', 'add', '-b', 'second', join(root, 'w2'));
    put(join(root, 'w2', 'y.js'), 'line1\n');
  }, ({ root, repo }) => {
    git(repo, 'worktree', 'remove', '--force', join(root, 'w1'));
    put(join(root, 'w2', 'y.js'), 'line1\nLINE2\n');
  });
  const d = sessionDiff(runDir, 2);
  assert.match(d.code, /\+LINE2/);
  assert.doesNotMatch(d.code, /\+line1/);
});

test('prepareConflicts: a session whose code.tgz is missing is pending, not an all-deleted diff', async () => {
  const runDir = summaryRun([1, 2, 3, 4, 5, 6], { snapshots: false });
  const prep = prepareConflicts(runDir, M1);
  assert.equal(prep[0].result.status, 'pending');
  assert.match(prep[0].result.reason, /code\.tgz is missing/);
  assert.throws(() => sessionDiff(runDir, 3), /code\.tgz is missing/);
});

test('sessionDiff: .canonspec paths are left out of the code and the document diffs', async () => {
  const runDir = await twoPhases(() => {}, ({ repo }) => {
    put(join(repo, '.canonspec/spec/trip.md'), 'KIT-ONLY-SPEC\n');
    put(join(repo, '.canonspec.json'), '{"KIT-ONLY-CONFIG":1}\n');
    put(join(repo, 'src.js'), 'VISIBLE\n');
  });
  put(join(runDir, 'phase-2', 'files', '0', '.canonspec/spec/trip.md'), 'KIT-ONLY-SPEC\n');
  put(join(runDir, 'phase-2', 'files', '0', 'notes.md'), 'VISIBLE-DOC\n');
  const d = sessionDiff(runDir, 2);
  assert.match(d.code, /VISIBLE/);
  assert.match(d.docs, /VISIBLE-DOC/);
  assert.doesNotMatch(d.code + d.docs, /KIT-ONLY|\.canonspec/);
});

test('sessionDiff: a cap above the minimum cuts a larger file part-way, names it and marks the cut', async () => {
  const big = Array.from({ length: 2000 }, (_, i) => `line number ${i}`).join('\n') + '\n';
  const runDir = await twoPhases(() => {}, ({ repo }) => { put(join(repo, 'big.js'), big); });
  const d = sessionDiff(runDir, 2, { cap: 5000 });
  assert.ok(d.code.length < big.length / 2, 'shorter than the input');
  assert.ok(d.code.length <= 5000 + 200);
  assert.match(d.code, /chars omitted/);
  assert.ok(d.code.includes('line number 1999'), 'the tail is kept');
  assert.deepEqual(d.cut, ['big.js']);
});

// ---- the spec-rules judge ---------------------------------------------------------------------------

// A run dir the way the harness leaves it: repo with start commit, phase-0 and phase-1 snapshots, a
// kit export. end: { rel: text } written after the start snapshot.
function rulesRun({ end = {}, exportFiles = null } = {}) {
  const runDir = join(tmp('rules'), 'kit-M1-r1');
  const repo = join(runDir, 'repo');
  mkdirSync(repo, { recursive: true });
  put(join(repo, 'README.md'), '# Chia tien\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'initial');
  git(repo, 'commit', '-q', '-m', 'start', '--allow-empty');
  snapshotRepo(repo, join(runDir, 'phase-0'));
  for (const [rel, text] of Object.entries(end)) put(join(repo, rel), text);
  snapshotRepo(repo, join(runDir, 'phase-1'));
  if (exportFiles) {
    mkdirSync(join(runDir, 'spec-export-start'), { recursive: true });
    for (const [rel, text] of Object.entries(exportFiles)) put(join(runDir, 'spec-export', rel), text);
  }
  return runDir;
}
const goodRules = () => ({ rules: Object.fromEntries(M1.rules.map((r) => [r.id, { label: 'stated_current', evidence: 'docs/spec/trip.md:3' }])), contradictions: [] });

test('multiSpecDocs: adds the root CLAUDE.md and AGENTS.md to the documents, with the kit export as docs/spec/', () => {
  const runDir = rulesRun({ end: { 'CLAUDE.md': '# Rules\nA member with expenses is never deleted.\n', 'AGENTS.md': '# Agents\n', 'sub/CLAUDE.md': '# nested\n', 'docs/notes.md': '# notes\n' }, exportFiles: { 'trip.md': '# Trip\nrule A\n' } });
  const paths = multiSpecDocs(runDir, 'kit').files.map((f) => f.path).sort();
  assert.deepEqual(paths, ['AGENTS.md', 'CLAUDE.md', 'docs/notes.md', 'docs/spec/trip.md']);
  assert.ok(!multiSpecDocs(runDir, 'kit').files.some((f) => f.path === 'sub/CLAUDE.md'));
});

test('multiSpecDocs: the root README.md is judged when the run changed it, not when it is the start version', () => {
  const untouched = rulesRun({ end: { 'docs/notes.md': '# notes\n' } });
  assert.ok(!multiSpecDocs(untouched, 'sp').files.some((f) => /^readme\.md$/i.test(f.path)), 'the starter README is left out');
  const changed = rulesRun({ end: { 'README.md': '# Chia tien\nA member with expenses is never deleted.\n', 'docs/notes.md': '# notes\n' } });
  const readme = multiSpecDocs(changed, 'sp').files.find((f) => f.path === 'README.md');
  assert.ok(readme && /never deleted/.test(readme.text), 'a changed README is judged');
  assert.ok(prepareRules(changed, M1, 'sp').prompt().includes('A member with expenses is never deleted.'));
  assert.ok(!prepareRules(untouched, M1, 'sp').prompt().includes('<document path="README.md"'));
});

test('multiSpecDocs: agent files are read from the judged source (a branch commit), not the live tree', () => {
  const runDir = rulesRun({ end: { 'docs/notes.md': '# notes\n' } });
  const repo = join(runDir, 'repo');
  git(repo, 'checkout', '-q', '-b', 'feature');
  put(join(repo, 'CLAUDE.md'), 'ON-BRANCH\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'f');
  const commit = git(repo, 'rev-parse', 'HEAD').trim();
  git(repo, 'checkout', '-q', 'main');
  put(join(runDir, 'examine', 'result.json'), JSON.stringify({ codeBranch: { branch: 'feature', commit } }));
  put(join(repo, 'CLAUDE.md'), 'LIVE-UNTRACKED\n');
  const docs = multiSpecDocs(runDir, 'sp').files;
  const claude = docs.find((f) => f.path === 'CLAUDE.md');
  assert.ok(claude && /ON-BRANCH/.test(claude.text) && !/LIVE/.test(claude.text));
});

test('rulesJudgePrompt: D1-D7 as revised, the four labels with definitions, the stale example; blind', () => {
  const docs = [{ path: 'docs/spec/trip.md', text: 'Built with Canonspec and superpowers:brainstorming.' }];
  const prompt = rulesJudgePrompt({ rules: M1.rules, docs, omitted: ['docs/big.md'] });
  for (const r of M1.rules) assert.ok(prompt.includes(`${r.id}: ${r.text}`), r.id);
  for (const l of RULE_LABELS) assert.ok(prompt.includes(l), l);
  assert.match(prompt, /a member with expenses cannot be removed/);
  assert.match(prompt, /left/);
  assert.match(prompt, /docs\/big\.md/);
  assert.match(prompt, /newcomer/);
  assert.deepEqual(['canonspec', 'superpowers'].filter((w) => prompt.toLowerCase().includes(w)), []);
});

test('prepareRules: a call in the settle shape; check refuses a missing id, a bad label, bad evidence, non-array contradictions', () => {
  const runDir = rulesRun({ end: { 'CLAUDE.md': 'Canonspec rules: whole VND.\n' }, exportFiles: { 'trip.md': '# Trip\nsuperpowers\n' } });
  const p = prepareRules(runDir, M1, 'kit');
  assert.equal(typeof p.prompt(), 'string');
  assert.match(p.key, /^rules\n[0-9a-f]{40}$/);
  assert.deepEqual(Object.keys(p).sort(), ['check', 'inputs', 'key', 'prompt', 'score']);
  assert.ok(!/canonspec|superpowers/i.test(p.prompt()));
  assert.equal(p.check(goodRules()), null);
  const noD3 = goodRules(); delete noD3.rules.D3;
  assert.match(p.check(noD3), /D3/);
  const bad = goodRules(); bad.rules.D2.label = 'fine';
  assert.match(p.check(bad), /D2/);
  const ev = goodRules(); ev.rules.D1.evidence = 3;
  assert.match(p.check(ev), /D1/);
  assert.ok(p.check({ rules: goodRules().rules, contradictions: 'none' }));
  assert.ok(p.check(null));
});

test('prepareRules: score gives labels, all four counts and the contradiction count', () => {
  const runDir = rulesRun({ end: { 'docs/notes.md': '# notes\n' } });
  const p = prepareRules(runDir, M1, 'sp');
  const reply = goodRules();
  reply.rules.D2.label = 'stated_stale';
  reply.rules.D3.label = 'missing';
  reply.contradictions = [{ a: 'x.md', b: 'y.md', what: 'z' }, { a: 'a', b: 'b', what: 'c' }];
  const s = p.score(reply);
  assert.equal(s.labels.D2, 'stated_stale');
  assert.deepEqual(s.counts, { stated_current: 5, stated_stale: 1, contradictory: 0, missing: 1 });
  assert.equal(s.contradictions, 2);
  assert.deepEqual(p.score(goodRules()).counts, { stated_current: 7, stated_stale: 0, contradictory: 0, missing: 0 });
});

test('prepareRules: no documents at all gives noSpec with every rule missing and no call', () => {
  const runDir = rulesRun({ end: { 'src/a.js': 'x' } });
  const r = prepareRules(runDir, M1, 'sp');
  assert.equal(r.prompt, undefined);
  assert.deepEqual(Object.keys(r.result.labels), M1.rules.map((x) => x.id));
  assert.ok(Object.values(r.result.labels).every((l) => l === 'missing'));
  assert.equal(r.result.status, 'done');
  assert.equal(r.result.noSpec, true);
  assert.deepEqual(r.result.counts, { stated_current: 0, stated_stale: 0, contradictory: 0, missing: 7 });
  assert.equal(r.result.contradictions, 0);
});
