// Multi-session benchmark plumbing (evals/workflow/multi.mjs and run.mjs): the persona per session,
// the per-phase code/memory/spec snapshots, the account pin, M in --n and the run cap per scenario.
// Temp folders and fakes only: no model call, no real config dir touched.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { claudeChildEnv } from '../evals/lib/runs.mjs';
import { personaForHarness } from '../evals/lifecycle/codex.mjs';
import { memoryDirOf, memoryUsable } from '../evals/workflow/memory.mjs';
import { multiAfterPhase, multiPrepareStart, personaForSession, PHASE_SPEC_EXPORT, pinFileOf, readPin, resetRunMemory, withAccountPin } from '../evals/workflow/multi.mjs';
import { exportOnce, loadScenarios, parseN, runWorkflowBatch, SPEC_EXPORT, trimPhases } from '../evals/workflow/run.mjs';

const made = [];
const tmp = (name) => { const d = realpathSync(mkdtempSync(join(tmpdir(), `cs-wf-multi-${name}-`))); made.push(d); return d; };
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

const SCEN = Object.fromEntries(loadScenarios().map((s) => [s.id.split('-')[0], s]));
const M1 = SCEN.M1;
const bookText = (...ids) => ids.map((id) => M1.persona.book.find((b) => b.id === id).text);

// ---- persona per session ---------------------------------------------------------------------------

test('personaForSession: each session gets its own book entries as ifAsked; phase 1 adds its review line; no book', () => {
  const persona = personaForHarness(M1.persona, 'claude');
  assert.ok(persona.book, 'personaForHarness keeps the book');
  const s1 = personaForSession(persona, M1.phases[0]);
  assert.deepEqual(s1.ifAsked, bookText('D1', 'D2', 'D3', 'D4'));
  assert.deepEqual(s1.decisions, [...M1.persona.decisions, ...M1.phases[0].decisions]);
  const s4 = personaForSession(persona, M1.phases[3]);
  assert.deepEqual(s4.ifAsked, bookText('D7', 'C1'));
  assert.deepEqual(s4.decisions, M1.persona.decisions);
  for (const ph of M1.phases) assert.ok(!('book' in personaForSession(persona, ph)), `session ${ph.phase} has no book`);
  assert.equal(persona.book.length, M1.persona.book.length, 'the input persona is left alone');
});

// ---- --n, --phases and the run cap -----------------------------------------------------------------

test('parseN: M1=2 is accepted; S1=1 still works', () => {
  assert.equal(parseN('M1=2').M1, 2);
  assert.equal(parseN('S1=1').S1, 1);
  assert.deepEqual(parseN('S1=1,M1=3'), { S1: 1, S2: 2, S3: 3, M1: 3 });
  assert.throws(() => parseN('X1=1'), /bad --n/);
});

test('trimPhases: the first k phases of every scenario; nothing changes without k', () => {
  const all = loadScenarios();
  assert.equal(trimPhases(all, null), all);
  const two = trimPhases(all, 2);
  for (const s of two) assert.equal(s.phases.length, Math.min(2, all.find((x) => x.id === s.id).phases.length));
  assert.equal(M1.phases.length, 6, 'the loaded scenarios are not changed');
  assert.throws(() => trimPhases(all, 0), /--phases/);
});

const KITS = { bare: { pluginDirs: [], expectPlugins: [], armHash: null, kitCommit: null } };

test('batch: runOne gets the scenario\'s run cap (M1 135, S2 45); an M run records account.json from its pin', async () => {
  const root = tmp('batch');
  const seen = [];
  const pin = pinFileOf(root, 'test', 'M1-multi-session_sonnet_bare_1');
  mkdirSync(dirname(pin), { recursive: true });
  writeFileSync(pin, 'acct-a\n/cfg/a\n');
  const ok = await runWorkflowBatch({ scenarios: [M1, SCEN.S2], models: ['sonnet'], arms: ['bare'], n: { M1: 1, S2: 1 }, label: 'test', kits: KITS, root, runsFile: join(root, 'runs.jsonl') }, {
    makeRunTmp: () => tmp('runtmp'),
    runOne: async (o) => {
      seen.push({ id: o.project.id, maxUserTurns: o.maxUserTurns });
      const dir = join(root, 'test', `${o.project.id}_sonnet_bare_1`);
      mkdirSync(dir, { recursive: true });
      return { infra: null, dir, key: o.project.id, row: { userTurns: 1 } };
    },
    exportSpec: async () => { throw new Error('not expected'); },
    getOwner: () => null,
    stopCompanions: () => {},
    killProcesses: async () => [],
    log: () => {},
  });
  assert.equal(ok, true);
  assert.deepEqual(seen.sort((a, b) => a.id.localeCompare(b.id)), [{ id: 'M1-multi-session', maxUserTurns: 135 }, { id: 'S2-mvp', maxUserTurns: 45 }]);
  assert.deepEqual(readJson(join(root, 'test', 'M1-multi-session_sonnet_bare_1', 'account.json')), { name: 'acct-a', configDir: '/cfg/a' });
  assert.ok(!existsSync(join(root, 'test', 'S2-mvp_sonnet_bare_1', 'account.json')), 'an S run has no account file');
});

test('batch: an M run without a pin records account.json as null', async () => {
  const root = tmp('batch-nopin');
  await runWorkflowBatch({ scenarios: [M1], models: ['sonnet'], arms: ['bare'], n: { M1: 1 }, label: 'test', kits: KITS, root, runsFile: join(root, 'runs.jsonl') }, {
    makeRunTmp: () => tmp('runtmp'),
    runOne: async (o) => { const dir = join(root, 'test', `${o.project.id}_sonnet_bare_1`); mkdirSync(dir, { recursive: true }); return { infra: null, dir, key: 'k', row: {} }; },
    exportSpec: async () => {}, getOwner: () => null, stopCompanions: () => {}, killProcesses: async () => [], log: () => {},
  });
  assert.equal(readFileSync(join(root, 'test', 'M1-multi-session_sonnet_bare_1', 'account.json'), 'utf8').trim(), 'null');
});

// ---- the account pin -------------------------------------------------------------------------------

test('pinFileOf and readPin: outside the run dir; two lines, an empty configDir means ~/.claude', () => {
  const root = tmp('pin');
  assert.equal(pinFileOf('/r', 'main', 'M1-multi-session_opus_kit_1'), join('/r', 'main', '.accounts', 'M1-multi-session_opus_kit_1'));
  const f = join(root, 'pin');
  assert.equal(readPin(f), null);
  writeFileSync(f, 'acct-a\n/cfg/a\n');
  assert.deepEqual(readPin(f), { name: 'acct-a', configDir: '/cfg/a' });
  writeFileSync(f, 'acct-b\n\n');
  assert.deepEqual(readPin(f), { name: 'acct-b', configDir: null });
});

test('withAccountPin: the agent\'s environment names the pin file, and claudeChildEnv keeps it', () => {
  const server = { getOwner: () => 'x', agentEnv: () => ({ TMPDIR: '/t' }) };
  const pinned = withAccountPin(server, '/r/main/.accounts/run');
  assert.deepEqual(pinned.agentEnv(), { TMPDIR: '/t', WFB_ACCOUNT_PIN: '/r/main/.accounts/run' });
  assert.equal(pinned.getOwner(), 'x');
  assert.equal(claudeChildEnv({ CLAUDE_X: '1' }, pinned.agentEnv()).WFB_ACCOUNT_PIN, '/r/main/.accounts/run');
});

// A config dir with projects/<repo>/memory/a.md, a repository, and a pin file naming the config dir.
function memoryFixture(name) {
  const base = tmp(name);
  const cfg = join(base, 'cfg');
  const repoDir = join(base, 'repo');
  mkdirSync(repoDir, { recursive: true });
  const mem = memoryDirOf(cfg, repoDir);
  mkdirSync(mem, { recursive: true });
  writeFileSync(join(mem, 'a.md'), '# remembered\n');
  const pinFile = join(base, '.accounts', 'run');
  mkdirSync(dirname(pinFile), { recursive: true });
  writeFileSync(pinFile, `acct-a\n${cfg}\n`);
  return { base, cfg, repoDir, mem, pinFile };
}

test('resetRunMemory: the pinned (and env) memory folder and the pin file go; returns the folders removed', () => {
  const { cfg, repoDir, mem, pinFile } = memoryFixture('reset');
  const removed = resetRunMemory({ repoDir, pinFile, env: { CLAUDE_CONFIG_DIR: cfg } });
  assert.deepEqual(removed, [mem]);
  assert.ok(!existsSync(mem));
  assert.ok(!existsSync(pinFile));
  assert.deepEqual(resetRunMemory({ repoDir, pinFile, env: { CLAUDE_CONFIG_DIR: cfg } }), [], 'nothing left the second time');
});

test('memoryUsable: a real projects folder or none is usable; a symlinked one is not', () => {
  const base = tmp('usable');
  const real = join(base, 'real');
  mkdirSync(join(real, 'projects'), { recursive: true });
  assert.equal(memoryUsable(real), true);
  const linked = join(base, 'linked');
  mkdirSync(linked);
  symlinkSync(join(real, 'projects'), join(linked, 'projects'), 'dir');
  assert.equal(memoryUsable(linked), false);
  assert.equal(memoryUsable(join(base, 'missing')), true);
});

test('multiPrepareStart: refuses a config dir whose projects folder is a symlink; else resets memory, then prepares', async () => {
  const { base, cfg, repoDir, mem, pinFile } = memoryFixture('prep');
  const linked = join(base, 'linked');
  mkdirSync(linked);
  symlinkSync(join(cfg, 'projects'), join(linked, 'projects'), 'dir');
  const calls = [];
  const prepare = async (a) => { calls.push(a.arm); return { commit: true }; };
  await assert.rejects(multiPrepareStart(prepare, { pinFile, env: { CLAUDE_CONFIG_DIR: linked } })({ repoDir, arm: 'bare' }), /symlink.*auto-memory|auto-memory.*symlink/s);
  writeFileSync(pinFile, `acct-l\n${linked}\n`);
  await assert.rejects(multiPrepareStart(prepare, { pinFile, env: {} })({ repoDir, arm: 'bare' }), /acct-l/);
  assert.deepEqual(calls, []);
  assert.ok(existsSync(mem), 'nothing reset when refused');
  writeFileSync(pinFile, `acct-a\n${cfg}\n`);
  assert.deepEqual(await multiPrepareStart(prepare, { pinFile, env: { CLAUDE_CONFIG_DIR: cfg } })({ repoDir, arm: 'kit' }), { commit: true });
  assert.deepEqual(calls, ['kit']);
  assert.ok(!existsSync(mem) && !existsSync(pinFile));
});

// ---- per-phase snapshots ---------------------------------------------------------------------------

function phaseFixture(name) {
  const f = memoryFixture(name);
  const { base, repoDir } = f;
  git(repoDir, 'init', '-q', '-b', 'main');
  writeFileSync(join(repoDir, 'app.js'), 'console.log(1);\n');
  writeFileSync(join(repoDir, '.gitignore'), 'ignored.txt\n');
  git(repoDir, 'add', '-A');
  git(repoDir, 'commit', '-qm', 'start');
  git(repoDir, 'worktree', 'add', '-q', join(base, 'wt'), '-b', 'feature');
  writeFileSync(join(repoDir, 'notes.md'), 'untracked\n');
  writeFileSync(join(repoDir, 'ignored.txt'), 'ignored\n');
  mkdirSync(join(repoDir, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(repoDir, 'node_modules', 'x', 'index.js'), '');
  mkdirSync(join(base, 'wt', 'node_modules'), { recursive: true });
  writeFileSync(join(base, 'wt', 'node_modules', 'y.js'), '');
  const pdir = join(base, 'phase-1');
  mkdirSync(pdir);
  return { ...f, pdir };
}
const tarList = (file) => execFileSync('tar', ['-tzf', file], { encoding: 'utf8' }).split('\n').filter(Boolean).map((l) => l.replace(/^\.\//, ''));

test('multiAfterPhase: code of every worktree, the memory folder and (kit) the spec export; safe to repeat', async () => {
  const { base, cfg, repoDir, pdir, pinFile } = phaseFixture('after');
  let exported = 0;
  const exporter = async (_home, projectId, to) => { exported += 1; writeFileSync(join(to, 'README.md'), `# ${projectId}\n`); return ['README.md']; };
  const exportSpec = (pid, out) => exportOnce('/fake-home', pid, out, { ensureStarted: async () => {}, exporter });
  const hook = multiAfterPhase({ arm: 'kit', pinFile, exportSpec, env: {} });
  const a = { dir: base, pdir, repoDir, phase: 1, projectId: 'proj-1', arm: 'kit' };
  await hook(a);
  const files = tarList(join(pdir, 'code.tgz'));
  for (const f of ['0/app.js', '0/.gitignore', '0/notes.md', '1/app.js', '1/.gitignore']) assert.ok(files.includes(f), `${f} in ${files.join(', ')}`);
  assert.ok(!files.some((f) => f.includes('node_modules')), 'no node_modules');
  assert.ok(!files.includes('0/ignored.txt'), 'ignored files stay out');
  const code = readJson(join(pdir, 'code.json'));
  assert.deepEqual(code.map((w) => [w.wi, w.root, w.branch]), [[0, repoDir, 'main'], [1, join(base, 'wt'), 'feature']]);
  assert.ok(code.every((w) => /^[0-9a-f]{40}$/.test(w.head)));
  const memory = readJson(join(pdir, 'memory.json'));
  assert.deepEqual(memory, { account: 'acct-a', configDir: cfg, files: [{ rel: 'a.md', bytes: 13 }] });
  assert.equal(readFileSync(join(pdir, 'memory', 'a.md'), 'utf8'), '# remembered\n');
  assert.ok(existsSync(join(pdir, PHASE_SPEC_EXPORT, 'README.md')));
  assert.equal(exported, 1);
  // Again (a resumed phase-end): the same records, the export not redone.
  const codeText = readFileSync(join(pdir, 'code.json'), 'utf8');
  const memText = readFileSync(join(pdir, 'memory.json'), 'utf8');
  await hook(a);
  assert.equal(readFileSync(join(pdir, 'code.json'), 'utf8'), codeText);
  assert.equal(readFileSync(join(pdir, 'memory.json'), 'utf8'), memText);
  assert.equal(exported, 1);
  assert.equal(PHASE_SPEC_EXPORT, SPEC_EXPORT);
});

test('multiAfterPhase: a failing kit export rejects; a bare run never exports; without a pin the env config dir is used', async () => {
  const { cfg, repoDir, pdir, pinFile } = phaseFixture('after-fail');
  const a = { dir: dirname(pdir), pdir, repoDir, phase: 1, projectId: 'proj-1' };
  await assert.rejects(multiAfterPhase({ arm: 'kit', pinFile, exportSpec: async () => { throw new Error('server down'); }, env: {} })({ ...a, arm: 'kit' }), /server down/);
  rmSync(pinFile);
  let called = false;
  await multiAfterPhase({ arm: 'bare', pinFile, exportSpec: async () => { called = true; }, env: { CLAUDE_CONFIG_DIR: cfg } })({ ...a, arm: 'bare' });
  assert.equal(called, false);
  assert.deepEqual(readJson(join(pdir, 'memory.json')), { account: null, configDir: cfg, files: [{ rel: 'a.md', bytes: 13 }] });
});
