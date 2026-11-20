import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  AGENTS_BLOCK, AgentsMdError, END_MARK, START_MARK,
  applyBlock, blockState, findGitRoot, removeBlock, runAgentsMd, targetFiles,
} from '../lib/agents-md.mjs';

const cleanup = [];
process.on('exit', () => { for (const d of cleanup) rmSync(d, { recursive: true, force: true }); });

function gitRepo(files = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cs-agentsmd-'));
  cleanup.push(root);
  mkdirSync(join(root, '.git'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  return root;
}

// Symlinks need privileges on Windows; returns false when the platform refuses.
function trySymlink(target, path) {
  try {
    symlinkSync(target, path);
    return true;
  } catch (err) {
    if (err.code === 'EPERM') return false;
    throw err;
  }
}

const read = (root, name) => readFileSync(join(root, name), 'utf8');
const run = (cwd, opts = {}) => {
  const lines = [];
  const code = runAgentsMd({ cwd, print: (l) => lines.push(l), ...opts });
  return { code, lines };
};
const INPUTS = ['# Repo\n', '# Repo', '# Repo\n\n\n'];

test('applyBlock on a missing file', () => {
  assert.equal(applyBlock(null), START_MARK + '\n' + AGENTS_BLOCK + '\n' + END_MARK + '\n');
});

test('applyBlock appends after one blank line', () => {
  for (const input of INPUTS) assert.ok(applyBlock(input).startsWith('# Repo\n\n' + START_MARK), JSON.stringify(input));
});

test('applyBlock replaces only between markers', () => {
  const input = 'A\n' + START_MARK + '\nold\n' + END_MARK + '\nB\n';
  assert.equal(applyBlock(input), 'A\n' + START_MARK + '\n' + AGENTS_BLOCK + '\n' + END_MARK + '\nB\n');
});

test('applyBlock keeps CRLF', () => {
  const out = applyBlock('A\r\n');
  assert.ok(!/(^|[^\r])\n/.test(out));
  assert.ok(out.startsWith('A\r\n\r\n<!-- canonspec:start -->\r\n'));
});

test('applyBlock is idempotent', () => {
  for (const input of INPUTS) assert.equal(applyBlock(applyBlock(input)), applyBlock(input));
});

test('broken markers refuse', () => {
  const broken = [
    START_MARK + '\nx\n',
    END_MARK + '\nx\n' + START_MARK + '\n',
    START_MARK + '\n' + START_MARK + '\n' + END_MARK + '\n',
  ];
  for (const text of broken) {
    assert.throws(() => applyBlock(text), AgentsMdError);
    assert.throws(() => removeBlock(text), AgentsMdError);
    assert.throws(() => blockState(text), AgentsMdError);
  }
});

test('removeBlock undoes applyBlock', () => {
  assert.equal(removeBlock(applyBlock('# Repo\n')), '# Repo\n');
  assert.equal(removeBlock('# Repo\n'), '# Repo\n');
});

test('blockState', () => {
  assert.equal(blockState(null), 'missing');
  assert.equal(blockState('# Repo\n'), 'missing');
  assert.equal(blockState(START_MARK + '\nother\n' + END_MARK + '\n'), 'outdated');
  assert.equal(blockState(applyBlock('# Repo\n')), 'current');
});

test('targetFiles', (t) => {
  assert.deepEqual(targetFiles(gitRepo()), ['CLAUDE.md', 'AGENTS.md']);
  assert.deepEqual(targetFiles(gitRepo({ 'CLAUDE.md': 'See:\n@AGENTS.md\n' })), ['AGENTS.md']);
  const root = gitRepo({ 'AGENTS.md': '# a\n' });
  if (!trySymlink('AGENTS.md', join(root, 'CLAUDE.md'))) return t.skip('symlinks not permitted');
  assert.deepEqual(targetFiles(root), ['AGENTS.md']);
});

test('findGitRoot walks up and refuses outside a repository', () => {
  const root = gitRepo();
  mkdirSync(join(root, 'a', 'b'), { recursive: true });
  assert.equal(findGitRoot(join(root, 'a', 'b')), root);
});

test('runAgentsMd writes both files at the git root', () => {
  const root = gitRepo();
  const cwd = join(root, 'src', 'deep');
  mkdirSync(cwd, { recursive: true });
  const first = run(cwd);
  assert.equal(first.code, 0);
  assert.deepEqual(first.lines, ['created: CLAUDE.md', 'created: AGENTS.md']);
  assert.equal(read(root, 'CLAUDE.md'), applyBlock(null));
  assert.equal(read(root, 'AGENTS.md'), applyBlock(null));
  assert.deepEqual(run(cwd).lines, ['unchanged: CLAUDE.md', 'unchanged: AGENTS.md']);
});

test("runAgentsMd keeps the user's text", () => {
  const root = gitRepo({ 'AGENTS.md': '# Rules\n\nUse tabs.\n' });
  const { lines } = run(root);
  assert.ok(read(root, 'AGENTS.md').startsWith('# Rules\n\nUse tabs.\n\n<!-- canonspec:start -->'));
  assert.ok(lines.includes('updated: AGENTS.md'));
});

test('runAgentsMd with a symlinked CLAUDE.md', (t) => {
  const root = gitRepo({ 'AGENTS.md': '# a\n' });
  if (!trySymlink('AGENTS.md', join(root, 'CLAUDE.md'))) return t.skip('symlinks not permitted');
  run(root);
  assert.equal(lstatSync(join(root, 'CLAUDE.md')).isSymbolicLink(), true);
  assert.equal(blockState(read(root, 'AGENTS.md')), 'current');
});

test('--check reports and never writes', () => {
  const root = gitRepo({ 'AGENTS.md': START_MARK + '\nold\n' + END_MARK + '\n' });
  const before = run(root, { check: true });
  assert.equal(before.code, 1);
  assert.ok(before.lines.includes('missing: CLAUDE.md'));
  assert.ok(before.lines.includes('outdated: AGENTS.md'));
  assert.equal(existsSync(join(root, 'CLAUDE.md')), false);
  assert.equal(read(root, 'AGENTS.md'), START_MARK + '\nold\n' + END_MARK + '\n');
  run(root);
  assert.equal(run(root, { check: true }).code, 0);
});

test('--remove keeps non-block text and never creates files', () => {
  const root = gitRepo({ 'CLAUDE.md': '# Mine\n' });
  run(root);
  const { code, lines } = run(root, { remove: true });
  assert.equal(code, 0);
  assert.deepEqual(lines, ['removed: CLAUDE.md', 'removed: AGENTS.md']);
  assert.equal(read(root, 'CLAUDE.md'), '# Mine\n');
  assert.equal(run(root, { remove: true }).lines[0], 'unchanged: CLAUDE.md');

  const empty = gitRepo();
  assert.equal(run(empty, { remove: true }).code, 0);
  assert.equal(existsSync(join(empty, 'CLAUDE.md')), false);
  assert.equal(existsSync(join(empty, 'AGENTS.md')), false);
});

test('--check with --remove is refused', () => {
  assert.throws(() => run(gitRepo(), { check: true, remove: true }), /--check and --remove cannot be combined/);
});

test('outside a git repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-agentsmd-nogit-'));
  cleanup.push(dir);
  assert.throws(() => run(dir), (e) => e instanceof AgentsMdError && e.exitCode === 2 && /not inside a git repository/.test(e.message));
  assert.equal(existsSync(join(dir, 'CLAUDE.md')), false);
});

test('broken markers in one file leave every file untouched', () => {
  const root = gitRepo({ 'CLAUDE.md': START_MARK + '\n' });
  assert.throws(() => run(root), AgentsMdError);
  assert.equal(existsSync(join(root, 'AGENTS.md')), false);
});

test('--remove cleans both files even when CLAUDE.md now imports @AGENTS.md', () => {
  const root = gitRepo({ 'CLAUDE.md': '# Mine\n', 'AGENTS.md': '# Agents\n' });
  run(root);
  assert.ok(read(root, 'CLAUDE.md').includes(START_MARK));
  writeFileSync(join(root, 'CLAUDE.md'), read(root, 'CLAUDE.md') + '\n@AGENTS.md\n');
  assert.deepEqual(targetFiles(root), ['AGENTS.md']);
  const { code } = run(root, { remove: true });
  assert.equal(code, 0);
  assert.equal(read(root, 'CLAUDE.md').includes(START_MARK), false);
  assert.equal(read(root, 'AGENTS.md').includes(START_MARK), false);
});

test('--remove never touches a symlinked CLAUDE.md and handles AGENTS.md once', (t) => {
  const root = gitRepo({ 'AGENTS.md': '# Agents\n' });
  run(root);
  rmSync(join(root, 'CLAUDE.md'));
  if (!trySymlink('AGENTS.md', join(root, 'CLAUDE.md'))) return t.skip('symlinks not permitted');
  const { code, lines } = run(root, { remove: true });
  assert.equal(code, 0);
  assert.deepEqual(lines, ['removed: AGENTS.md']);
  assert.ok(lstatSync(join(root, 'CLAUDE.md')).isSymbolicLink());
  assert.equal(read(root, 'AGENTS.md'), '# Agents\n');
});

test('a file that cannot be read exits 2 with its name', () => {
  const root = gitRepo();
  mkdirSync(join(root, 'AGENTS.md'));
  assert.throws(() => run(root), (e) => e instanceof AgentsMdError && e.exitCode === 2 && /AGENTS\.md/.test(e.message));
  assert.throws(() => run(root, { check: true }), (e) => e instanceof AgentsMdError && /AGENTS\.md/.test(e.message));
});

test('the block names the canonspec-dev skills by plugin and no longer says canonspec-kit skills', () => {
  assert.match(AGENTS_BLOCK, /canonspec-dev[^\n]*`spec-audit`/);
  assert.doesNotMatch(AGENTS_BLOCK, /canonspec-kit skills/);
});
