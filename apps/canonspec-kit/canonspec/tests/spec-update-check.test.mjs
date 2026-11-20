// Stop hook spec-update-check.mjs: the decision rule run against real temp git
// repositories and JSONL transcript fixtures. No model call, no harness CLI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  BLOCK_MARKER,
  SPEC_WRITE_TOOLS,
  configSkipDirs,
  decide,
  findRepo,
  recordResume,
  isAppFile,
  workInProgress,
} from '../../plugins/canonspec-dev/hooks/spec-update-check.mjs';

const HOOK = fileURLToPath(new URL('../../plugins/canonspec-dev/hooks/spec-update-check.mjs', import.meta.url));
const tmp = (label) => mkdtempSync(join(tmpdir(), `canonspec-kit-stop-${label}-`));

// Session start: an hour ago, so every fixture time below is in the past and
// mtimes / commit dates can be placed before or after it explicitly.
const T = Math.floor(Date.now() / 1000) * 1000 - 3_600_000;

function git(root, args, dateMs) {
  const env = { ...process.env };
  if (dateMs !== undefined) {
    const d = `@${Math.floor(dateMs / 1000)} +0000`;
    env.GIT_AUTHOR_DATE = d;
    env.GIT_COMMITTER_DATE = d;
  }
  return execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

/** Write a file under root with an explicit mtime (ms). */
function writeAt(root, rel, content, mtimeMs) {
  const path = join(root, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  if (mtimeMs !== undefined) utimesSync(path, mtimeMs / 1000, mtimeMs / 1000);
}

function makeRepo({ canonspec = true, config = {} } = {}) {
  const root = tmp('repo');
  git(root, ['init', '-q']);
  writeAt(root, 'src/app.js', 'export const a = 1;\n');
  writeAt(root, 'README.md', '# app\n');
  if (canonspec) writeAt(root, '.canonspec.json', JSON.stringify({ projectId: 'p1', ...config }));
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'init'], T - 600_000);
  return root;
}

const ts = (ms) => new Date(ms).toISOString();
const toolUse = (name, input, id, ms) => ({
  type: 'assistant',
  timestamp: ts(ms),
  message: { content: [{ type: 'tool_use', id, name, input }] },
});
const toolResult = (id, isError, ms, content = 'ok') => ({
  type: 'user',
  timestamp: ts(ms),
  message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content }] },
});
const userText = (ms) => ({ type: 'user', timestamp: ts(ms), message: { content: 'please change it' } });

function transcript(entries, dir = tmp('transcript')) {
  const file = join(dir, 'sess-1.jsonl');
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return file;
}

const WRITE = 'mcp__spec-tool__write_screen_spec';

function input(root, file, extra = {}) {
  return { session_id: 'sess-1', transcript_path: file, cwd: root, hook_event_name: 'Stop', stop_hook_active: false, ...extra };
}

function stateFile(stateDir) {
  return join(stateDir, 'sess-1.json');
}

test('SPEC_WRITE_TOOLS has the spec-tool write tools', () => {
  assert.ok(SPEC_WRITE_TOOLS.has('mcp__spec-tool__write_screen_spec'));
  assert.ok(SPEC_WRITE_TOOLS.has('mcp__spec-tool__add_node_comment'));
  for (const name of ['delete_spec_item', 'update_shared_spec', 'delete_acceptance_criterion', 'set_screen_fixture']) {
    assert.ok(SPEC_WRITE_TOOLS.has(`mcp__spec-tool__${name}`), name);
  }
  assert.equal(SPEC_WRITE_TOOLS.size, 14);
  assert.equal(BLOCK_MARKER, 'Canonspec spec check:');
});

test('isAppFile', () => {
  for (const p of ['src/app.js', 'app/Http/Controllers/A.php']) assert.equal(isAppFile(p), true, p);
  for (const p of [
    'tests/a.test.js',
    'src/a.spec.ts',
    'src/AwardTest.php',
    'docs/x.md',
    'README.md',
    'design/a.html',
    '.canonspec/spec/A.md',
    '.github/workflows/ci.yml',
    'pnpm-lock.yaml',
    'spec/models/user_spec.rb',
    'packages/web/__tests__/x.js',
    'pkg/foo_test.go',
    'test_app.py',
    'notes.txt',
  ]) {
    assert.equal(isAppFile(p), false, p);
  }
});

test('isAppFile skips the configured designDir and qaDir', () => {
  const root = tmp('skip');
  const skip = configSkipDirs({ root, configDir: root, config: { designDir: 'ui-mocks', qaDir: './quality/qa/' } });
  assert.deepEqual(skip, ['ui-mocks', 'quality/qa']);
  assert.equal(isAppFile('ui-mocks/home.html', skip), false);
  assert.equal(isAppFile('quality/qa/run.js', skip), false);
  assert.equal(isAppFile('quality/other.js', skip), true);
  assert.equal(isAppFile('src/ui-mocks/x.js', skip), true);
  assert.equal(isAppFile('ui-mocks/home.html'), true);
  // relative to the folder of .canonspec.json; the repository root itself is never skipped
  assert.deepEqual(configSkipDirs({ root, configDir: join(root, 'packages/web'), config: { designDir: 'mocks', qaDir: '.' } }), [
    'packages/web/mocks',
    'packages/web',
  ]);
  assert.deepEqual(configSkipDirs({ root, configDir: root, config: { designDir: '.' } }), []);
});

test('a design-only session in a custom designDir does not block', () => {
  const root = makeRepo({ config: { designDir: 'ui-mocks' } });
  writeAt(root, 'ui-mocks/home.html', '<p>x</p>\n', T + 1000);
  assert.deepEqual(decide({ input: input(root, transcript([userText(T)])), now: T + 5000, stateDir: tmp('state') }), {
    block: false,
  });
});

test('a deletion of a spec item counts as a spec write', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const del = 'mcp__spec-tool__delete_spec_item';
  const file = transcript([userText(T), toolUse(del, { itemId: 'i' }, 'toolu_1', T + 2000), toolResult('toolu_1', false, T + 2100)]);
  assert.deepEqual(decide({ input: input(root, file), now: T + 5000, stateDir: tmp('state') }), { block: false });
});

test('blocks once after an uncommitted app edit', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const file = transcript([userText(T)]);
  const stateDir = tmp('state');
  const r = decide({ input: input(root, file), now: T + 5000, stateDir });
  assert.equal(r.block, true);
  assert.ok(r.reason.startsWith(BLOCK_MARKER), r.reason);
  assert.match(r.reason, /src\/app\.js/);
  assert.equal(JSON.parse(readFileSync(stateFile(stateDir), 'utf8')).lastBlockAt, T + 5000);
});

test('reason has the exact wording', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const r = decide({ input: input(root, transcript([userText(T)])), now: T + 5000, stateDir: tmp('state') });
  assert.equal(
    r.reason,
    'Canonspec spec check: app code changed since the spec was last written (src/app.js). Before you finish, update the spec of the screens this changes, with a reason taken from the request (canonspec-dev:spec-drift-guard has the rules), or reply with one line starting "No spec change:" and why.',
  );
});

test('never blocks twice in a row', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const file = transcript([userText(T)]);
  const r = decide({ input: input(root, file, { stop_hook_active: true }), now: T + 5000, stateDir: tmp('state') });
  assert.deepEqual(r, { block: false });
});

test('no block after the block, until new code changes', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const file = transcript([userText(T)]);
  const stateDir = tmp('state');
  assert.equal(decide({ input: input(root, file), now: T + 5000, stateDir }).block, true);
  assert.deepEqual(decide({ input: input(root, file), now: T + 9000, stateDir }), { block: false });
  writeAt(root, 'src/app.js', 'export const a = 3;\n', T + 12_000);
  assert.equal(decide({ input: input(root, file), now: T + 15_000, stateDir }).block, true);
});

test('a resumed session counts only changes after the resume', () => {
  // The resumed transcript starts at the old run (T); the edit at T + 1000 was
  // made between the runs, so the stop after the resume at T + 2000 lets it go.
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const file = transcript([userText(T)]);
  const stateDir = tmp('state');
  recordResume({ input: { session_id: 'sess-1', hook_event_name: 'SessionStart', source: 'resume' }, now: T + 2000, stateDir });
  assert.deepEqual(decide({ input: input(root, file), now: T + 5000, stateDir }), { block: false });
  writeAt(root, 'src/app.js', 'export const a = 3;\n', T + 3000);
  assert.equal(decide({ input: input(root, file), now: T + 6000, stateDir }).block, true);
});

test('recordResume keeps lastBlockAt and ignores other sources', () => {
  const stateDir = tmp('state');
  const start = (source, now) => recordResume({ input: { session_id: 'sess-1', hook_event_name: 'SessionStart', source }, now, stateDir });
  writeFileSync(stateFile(stateDir), JSON.stringify({ lastBlockAt: T + 100 }));
  start('startup', T + 200);
  start('compact', T + 300);
  assert.deepEqual(JSON.parse(readFileSync(stateFile(stateDir), 'utf8')), { lastBlockAt: T + 100 });
  start('resume', T + 400);
  assert.deepEqual(JSON.parse(readFileSync(stateFile(stateDir), 'utf8')), { lastBlockAt: T + 100, resumedAt: T + 400 });
  recordResume({ input: { hook_event_name: 'SessionStart', source: 'resume' }, now: T + 500, stateDir });
  recordResume({ input: null, now: T + 500, stateDir });
  assert.deepEqual(JSON.parse(readFileSync(stateFile(stateDir), 'utf8')), { lastBlockAt: T + 100, resumedAt: T + 400 });
});

test('a block after a resume keeps resumedAt', () => {
  const root = makeRepo();
  const file = transcript([userText(T)]);
  const stateDir = tmp('state');
  recordResume({ input: { session_id: 'sess-1', hook_event_name: 'SessionStart', source: 'resume' }, now: T + 2000, stateDir });
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 3000);
  assert.equal(decide({ input: input(root, file), now: T + 5000, stateDir }).block, true);
  assert.deepEqual(JSON.parse(readFileSync(stateFile(stateDir), 'utf8')), { lastBlockAt: T + 5000, resumedAt: T + 2000 });
});

test('a spec write after the edit clears it', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const file = transcript([userText(T), toolUse(WRITE, { screenId: 's' }, 'toolu_1', T + 2000), toolResult('toolu_1', false, T + 2100)]);
  assert.deepEqual(decide({ input: input(root, file), now: T + 5000, stateDir: tmp('state') }), { block: false });
});

test('a failed spec write does not count', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const file = transcript([userText(T), toolUse(WRITE, { screenId: 's' }, 'toolu_1', T + 2000), toolResult('toolu_1', true, T + 2100)]);
  assert.equal(decide({ input: input(root, file), now: T + 5000, stateDir: tmp('state') }).block, true);
});

test('a spec write with no result yet does not count', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const file = transcript([userText(T), toolUse(WRITE, { screenId: 's' }, 'toolu_1', T + 2000)]);
  assert.equal(decide({ input: input(root, file), now: T + 5000, stateDir: tmp('state') }).block, true);
});

test('a spec write by a subagent counts', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const dir = tmp('transcript');
  const file = transcript([userText(T)], dir);
  const sub = join(dir, 'sess-1', 'subagents');
  mkdirSync(sub, { recursive: true });
  writeFileSync(
    join(sub, 'agent-1.jsonl'),
    [toolUse(WRITE, {}, 'toolu_9', T + 2000), toolResult('toolu_9', false, T + 2100)].map((e) => JSON.stringify(e)).join('\n'),
  );
  assert.deepEqual(decide({ input: input(root, file), now: T + 5000, stateDir: tmp('state') }), { block: false });
});

test('committed changes count', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n');
  git(root, ['commit', '-qam', 'change'], T + 5000);
  assert.equal(git(root, ['status', '--porcelain']), '');
  const r = decide({ input: input(root, transcript([userText(T)])), now: T + 10_000, stateDir: tmp('state') });
  assert.equal(r.block, true);
  assert.match(r.reason, /src\/app\.js/);
});

test('edit, then spec write, then commit: no block', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 60_000);
  git(root, ['commit', '-qam', 'change'], T + 180_000);
  const file = transcript([userText(T), toolUse(WRITE, {}, 'toolu_1', T + 120_000), toolResult('toolu_1', false, T + 120_100)]);
  assert.deepEqual(decide({ input: input(root, file), now: T + 200_000, stateDir: tmp('state') }), { block: false });
});

test('edit, then commit, no spec write: blocks', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 60_000);
  git(root, ['commit', '-qam', 'change'], T + 180_000);
  const r = decide({ input: input(root, transcript([userText(T)])), now: T + 200_000, stateDir: tmp('state') });
  assert.equal(r.block, true);
  assert.match(r.reason, /src\/app\.js/);
});

test('a committed removal counts by its folder mtime', () => {
  const root = makeRepo();
  writeAt(root, 'src/keep.js', 'k\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'keep'], T - 300_000);
  git(root, ['rm', '-q', 'src/app.js']);
  utimesSync(join(root, 'src'), (T + 60_000) / 1000, (T + 60_000) / 1000);
  git(root, ['commit', '-qm', 'rm'], T + 180_000);
  const r = decide({ input: input(root, transcript([userText(T)])), now: T + 200_000, stateDir: tmp('state') });
  assert.equal(r.block, true);
  assert.match(r.reason, /src\/app\.js/);
  const file = transcript([userText(T), toolUse(WRITE, {}, 'toolu_1', T + 120_000), toolResult('toolu_1', false, T + 120_100)]);
  assert.deepEqual(decide({ input: input(root, file), now: T + 200_000, stateDir: tmp('state') }), { block: false });
});

test('a committed git mv counts by the source folder mtime', () => {
  // git mv keeps the file's mtime, and git log folds a rename into its new path,
  // so only the removed source path (its folder changed in the session) shows it.
  const root = makeRepo();
  writeAt(root, 'src/keep.js', 'k\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'keep'], T - 300_000);
  mkdirSync(join(root, 'lib'));
  git(root, ['mv', 'src/app.js', 'lib/app.js']);
  utimesSync(join(root, 'lib/app.js'), (T - 600_000) / 1000, (T - 600_000) / 1000);
  utimesSync(join(root, 'src'), (T + 60_000) / 1000, (T + 60_000) / 1000);
  git(root, ['commit', '-qm', 'move'], T + 180_000);
  assert.equal(git(root, ['status', '--porcelain']), '');
  const r = decide({ input: input(root, transcript([userText(T)])), now: T + 200_000, stateDir: tmp('state') });
  assert.equal(r.block, true);
  assert.match(r.reason, /src\/app\.js/);
});

test('changes before the session do not count', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n');
  git(root, ['commit', '-qam', 'change'], T - 100_000);
  writeAt(root, 'src/app.js', 'export const a = 3;\n', T - 50_000);
  writeAt(root, 'src/new.js', 'x\n', T - 50_000);
  assert.deepEqual(decide({ input: input(root, transcript([userText(T)])), now: T + 10_000, stateDir: tmp('state') }), {
    block: false,
  });
});

test('non-app files only', () => {
  const root = makeRepo();
  writeAt(root, 'README.md', '# changed\n', T + 1000);
  writeAt(root, 'tests/a.test.js', 'test\n', T + 1000);
  assert.deepEqual(decide({ input: input(root, transcript([userText(T)])), now: T + 5000, stateDir: tmp('state') }), {
    block: false,
  });
});

/** Delete a file and set its folder's mtime (unlink touches the folder). */
function deleteAt(root, rel, dirMtimeMs) {
  unlinkSync(join(root, rel));
  const dir = dirname(join(root, rel));
  utimesSync(dir, dirMtimeMs / 1000, dirMtimeMs / 1000);
}

test('deleted app files count once, inside the window', () => {
  const root = makeRepo();
  deleteAt(root, 'src/app.js', T + 1000);
  const file = transcript([userText(T)]);
  const stateDir = tmp('state');
  const r = decide({ input: input(root, file), now: T + 5000, stateDir });
  assert.equal(r.block, true);
  assert.match(r.reason, /src\/app\.js/);
  // Next turn, nothing new: the deletion is before lastBlockAt.
  assert.deepEqual(decide({ input: input(root, file), now: T + 9000, stateDir }), { block: false });
  assert.deepEqual(decide({ input: input(root, file), now: T + 12_000, stateDir }), { block: false });
});

test('a deletion from before the session does not count', () => {
  const root = makeRepo();
  deleteAt(root, 'src/app.js', T - 50_000);
  const file = transcript([userText(T)]);
  const stateDir = tmp('state');
  for (const now of [T + 5000, T + 9000, T + 12_000]) {
    assert.deepEqual(decide({ input: input(root, file), now, stateDir }), { block: false });
  }
});

test('a deletion then a spec write does not block', () => {
  const root = makeRepo();
  deleteAt(root, 'src/app.js', T + 1000);
  const file = transcript([userText(T), toolUse(WRITE, {}, 'toolu_1', T + 2000), toolResult('toolu_1', false, T + 2100)]);
  assert.deepEqual(decide({ input: input(root, file), now: T + 5000, stateDir: tmp('state') }), { block: false });
});

test('a deletion whose folder is gone uses the nearest existing folder', () => {
  const root = makeRepo();
  writeAt(root, 'src/deep/x.js', 'x\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', 'deep'], T - 300_000);
  rmSync(join(root, 'src/deep'), { recursive: true });
  utimesSync(join(root, 'src'), (T - 50_000) / 1000, (T - 50_000) / 1000);
  const file = transcript([userText(T)]);
  assert.deepEqual(decide({ input: input(root, file), now: T + 5000, stateDir: tmp('state') }), { block: false });
  utimesSync(join(root, 'src'), (T + 1000) / 1000, (T + 1000) / 1000);
  const r = decide({ input: input(root, file), now: T + 5000, stateDir: tmp('state') });
  assert.equal(r.block, true);
  assert.match(r.reason, /src\/deep\/x\.js/);
});

test('work in progress holds off', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const todos = (status) => ({ todos: [{ content: 'a', status: 'completed', activeForm: 'a' }, { content: 'b', status, activeForm: 'b' }] });
  const wip = [userText(T), toolUse('TodoWrite', todos('in_progress'), 'toolu_1', T + 500), toolResult('toolu_1', false, T + 600)];
  assert.deepEqual(decide({ input: input(root, transcript(wip)), now: T + 5000, stateDir: tmp('state') }), { block: false });
  const done = [...wip, toolUse('TodoWrite', todos('completed'), 'toolu_2', T + 2000), toolResult('toolu_2', false, T + 2100)];
  assert.equal(decide({ input: input(root, transcript(done)), now: T + 5000, stateDir: tmp('state') }).block, true);
});

test('work in progress: TaskCreate / TaskUpdate', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const open = [
    userText(T),
    toolUse('TaskCreate', { subject: 'a', description: 'a' }, 'toolu_1', T + 100),
    toolResult('toolu_1', false, T + 150, 'Task #1 created successfully: a'),
    toolUse('TaskUpdate', { taskId: '1', status: 'in_progress' }, 'toolu_2', T + 200),
    toolResult('toolu_2', false, T + 250),
  ];
  assert.deepEqual(decide({ input: input(root, transcript(open)), now: T + 5000, stateDir: tmp('state') }), { block: false });
  const done = [...open, toolUse('TaskUpdate', { taskId: '1', status: 'completed' }, 'toolu_3', T + 300), toolResult('toolu_3', false, T + 350)];
  assert.equal(decide({ input: input(root, transcript(done)), now: T + 5000, stateDir: tmp('state') }).block, true);
});

test('work in progress: a TaskCreate result worded "created with id"', () => {
  const create = [
    userText(T),
    toolUse('TaskCreate', { subject: 'a', description: 'a' }, 'toolu_1', T + 100),
    toolResult('toolu_1', false, T + 150, 'Task created with id 7'),
  ];
  assert.equal(workInProgress(create), true);
  const done = [...create, toolUse('TaskUpdate', { taskId: '7', status: 'completed' }, 'toolu_2', T + 200), toolResult('toolu_2', false, T + 250)];
  assert.equal(workInProgress(done), false);
});

test('no .canonspec.json, the switch, and a subfolder cwd', () => {
  const plain = makeRepo({ canonspec: false });
  writeAt(plain, 'src/app.js', 'export const a = 2;\n', T + 1000);
  assert.deepEqual(decide({ input: input(plain, transcript([userText(T)])), now: T + 5000, stateDir: tmp('state') }), {
    block: false,
  });

  const off = makeRepo({ config: { specUpdateCheck: false } });
  writeAt(off, 'src/app.js', 'export const a = 2;\n', T + 1000);
  assert.deepEqual(decide({ input: input(off, transcript([userText(T)])), now: T + 5000, stateDir: tmp('state') }), {
    block: false,
  });

  const mono = makeRepo();
  mkdirSync(join(mono, 'packages/web'), { recursive: true });
  writeAt(mono, 'packages/web/src/page.js', 'x\n', T + 1000);
  const r = decide({ input: input(join(mono, 'packages/web'), transcript([userText(T)])), now: T + 5000, stateDir: tmp('state') });
  assert.equal(r.block, true);
  assert.match(r.reason, /packages\/web\/src\/page\.js/);
});

test('findRepo stops at the first .git', () => {
  const outer = tmp('outer');
  writeFileSync(join(outer, '.canonspec.json'), '{}');
  const inner = join(outer, 'inner');
  mkdirSync(join(inner, '.git'), { recursive: true });
  assert.equal(findRepo(inner), null);
  const root = makeRepo();
  const found = findRepo(join(root, 'src'));
  assert.equal(found.root, root);
  assert.equal(found.config.projectId, 'p1');
  writeFileSync(join(root, '.canonspec.json'), '{not json');
  assert.equal(findRepo(root), null);
});

test('reason lists at most 5 files', () => {
  const root = makeRepo();
  for (let i = 1; i <= 7; i++) writeAt(root, `src/f${i}.js`, 'x\n', T + 1000);
  const r = decide({ input: input(root, transcript([userText(T)])), now: T + 5000, stateDir: tmp('state') });
  assert.equal(r.block, true);
  assert.match(r.reason, /\(src\/f1\.js, src\/f2\.js, src\/f3\.js, src\/f4\.js, src\/f5\.js and 2 more\)/);
});

test('fails open: decide with a run that throws', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const run = () => {
    throw new Error('git broke');
  };
  assert.deepEqual(decide({ input: input(root, transcript([userText(T)])), now: T + 5000, stateDir: tmp('state'), run }), {
    block: false,
  });
});

// A fresh os.tmpdir() per spawn, so the hook's state file starts empty.
function spawnHook(stdin, dir = tmp('hookstate')) {
  const env = { ...process.env, TMPDIR: dir, TEMP: dir, TMP: dir };
  return spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', env });
}

test('fails open: main exits 0 with empty stdout', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const notGit = tmp('notgit');
  writeFileSync(join(notGit, '.canonspec.json'), '{}');
  const cases = [
    JSON.stringify(input(root, join(tmp('nothing'), 'missing.jsonl'))),
    JSON.stringify(input(notGit, transcript([userText(T)]))),
    'not json',
    '',
  ];
  for (const stdin of cases) {
    const r = spawnHook(stdin);
    assert.equal(r.status, 0, stdin);
    assert.equal(r.stdout, '', stdin);
  }
});

test('main on SessionStart resume writes the state and prints nothing', () => {
  const dir = tmp('hookstate');
  const r = spawnHook(JSON.stringify({ session_id: 'sess-1', hook_event_name: 'SessionStart', source: 'resume', cwd: dir }), dir);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  const saved = JSON.parse(readFileSync(join(dir, 'canonspec-kit-stop', 'sess-1.json'), 'utf8'));
  assert.ok(Number.isFinite(saved.resumedAt));
});

test('main prints the block JSON', () => {
  const root = makeRepo();
  writeAt(root, 'src/app.js', 'export const a = 2;\n', T + 1000);
  const r = spawnHook(JSON.stringify(input(root, transcript([userText(T)]))));
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.ok(out.reason.startsWith(BLOCK_MARKER));
  assert.ok(existsSync(HOOK));
});
