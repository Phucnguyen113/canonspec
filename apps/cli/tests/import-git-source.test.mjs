// resolveSource / githubWebUrl, against throwaway git repos in temp dirs.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { CommandError } from '../lib/agent.mjs';
import { discoverSpecFolder } from '../lib/import/discover.mjs';
import { githubWebUrl, resolveSource } from '../lib/import/git-source.mjs';
import { fixtureAt } from './fixture-at.mjs';
import { commitAll, copyFixture, git, init } from './helpers/git-repo.mjs';

const dirs = [];
let repo;
let specs;
let first;
let head;

// .native, as resolveSource does: on Windows the temp dir can be a short name (RUNNER~1).
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'canonspec-git-test-')));
  dirs.push(dir);
  return dir;
};
const extractions = () => readdirSync(tmpdir()).filter((n) => n.startsWith('canonspec-ref-')).sort();
const rejectsWith = (promise, message) =>
  assert.rejects(promise, (err) => err instanceof CommandError && err.message === message);

before(async () => {
  repo = tempDir();
  specs = join(repo, 'specs-x');
  await init(repo);
  copyFixture(1, specs);
  writeFileSync(join(repo, 'outside.txt'), 'not part of the spec folder\n');
  first = await commitAll(repo, 'v1');
  copyFixture(2, specs);
  head = await commitAll(repo, 'v2');
  await git(repo, 'remote', 'add', 'origin', 'git@github.com-work:org/repo.git');
});
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test('--ref reads the folder as it was at that commit, and cleanup removes the copy', async () => {
  const source = await resolveSource({ path: specs, ref: 'HEAD~1' });
  try {
    assert.equal(source.commit, first);
    assert.match(source.commit, /^[0-9a-f]{40}$/);
    assert.equal(source.prefix, 'specs-x/');
    assert.equal(source.root, repo);
    assert.equal(source.ref, 'HEAD~1');
    assert.equal(source.dirty, false);
    assert.equal(source.repoUrl, 'https://github.com/org/repo');
    assert.notEqual(source.readPath, specs);
    assert.equal(basename(source.readPath), 'specs-x');
    assert.equal(source.readRoot, resolve(source.readPath));
    assert.ok(existsSync(join(source.readPath, 'specs/_common/messages.md')));
    const original = fixtureAt(1);
    dirs.push(original);
    const spec = 'specs/sc0101/sc0101_SPEC.md';
    assert.equal(readFileSync(join(source.readPath, spec), 'utf8'), readFileSync(join(original, spec), 'utf8'));
    assert.ok(!existsSync(join(source.readPath, '..', 'outside.txt')));
  } finally {
    source.cleanup();
  }
  assert.ok(!existsSync(source.readPath));
  source.cleanup(); // a second call is harmless
});

test('without --ref the working tree is read and HEAD is reported', async () => {
  const source = await resolveSource({ path: specs });
  assert.equal(source.readPath, specs);
  assert.equal(source.readRoot, specs);
  assert.equal(source.commit, head);
  assert.equal(source.dirty, false);
  assert.equal(source.ref, null);
  assert.equal(source.prefix, 'specs-x/');
  source.cleanup();
  assert.ok(existsSync(specs));
});

test('dirty: a changed file under the path counts, one outside it does not', async () => {
  try {
    appendFileSync(join(repo, 'outside.txt'), 'changed\n');
    assert.equal((await resolveSource({ path: specs })).dirty, false);
    appendFileSync(join(specs, 'docs/glossary.md'), 'changed\n');
    assert.equal((await resolveSource({ path: specs })).dirty, true);
  } finally {
    await git(repo, 'checkout', '-q', '--', '.');
  }
});

test('dirty: whatever discovery reads beyond the given path counts too', async () => {
  const spec = join(specs, 'specs/sc0101/sc0101_SPEC.md');
  for (const [path, edited] of [
    [spec, 'specs/sc0101/sc0101_QA.md'],
    [spec, 'docs/glossary.md'],
    [join(specs, 'specs'), 'docs/glossary.md'],
  ]) {
    try {
      appendFileSync(join(specs, edited), 'changed\n');
      assert.equal((await resolveSource({ path })).dirty, true, `${basename(path)}: ${edited}`);
    } finally {
      await git(repo, 'checkout', '-q', '--', '.');
    }
  }
});

test('a single _SPEC.md at a ref: the folder above specs/ is extracted', async () => {
  const source = await resolveSource({ path: join(specs, 'specs/sc0101/sc0101_SPEC.md'), ref: first });
  try {
    assert.equal(source.prefix, 'specs-x/');
    assert.ok(source.readPath.endsWith(join('specs-x', 'specs', 'sc0101', 'sc0101_SPEC.md')));
    assert.equal(source.readRoot, join(source.readPath, '..', '..', '..'));
    const found = discoverSpecFolder(source.readPath, { root: source.readRoot });
    assert.equal(found.root, source.readRoot);
    assert.equal(basename(found.root), 'specs-x');
    assert.deepEqual(found.notes, []);
  } finally {
    source.cleanup();
  }
});

test('the specs/ folder itself at a ref: docs/ beside it is extracted too', async () => {
  const source = await resolveSource({ path: join(specs, 'specs'), ref: first });
  try {
    assert.equal(source.prefix, 'specs-x/');
    assert.equal(source.readRoot, join(source.readPath, '..'));
    assert.ok(discoverSpecFolder(source.readPath).docs.length > 0);
  } finally {
    source.cleanup();
  }
});

test('the spec folder is the repository itself: empty prefix, folder name kept', async () => {
  const dir = tempDir();
  await init(dir);
  copyFixture(1, join(dir, 'ssot'));
  await init(join(dir, 'ssot'));
  const commit = await commitAll(join(dir, 'ssot'), 'v1');
  const source = await resolveSource({ path: join(dir, 'ssot'), ref: 'HEAD' });
  try {
    assert.equal(source.commit, commit);
    assert.equal(source.prefix, '');
    assert.equal(source.repoUrl, null);
    assert.equal(basename(source.readPath), 'ssot');
    assert.ok(existsSync(join(source.readPath, 'specs/_common/messages.md')));
  } finally {
    source.cleanup();
  }
});

test('an unknown ref is rejected', async () => {
  await rejectsWith(resolveSource({ path: specs, ref: 'nope' }), 'git does not know nope; run git fetch first?');
  await rejectsWith(resolveSource({ path: specs, ref: '--all' }), 'git does not know --all; run git fetch first?');
});

test('a folder that is not in the ref is rejected and leaves no temp dir', async () => {
  const added = join(repo, 'later');
  copyFixture(1, added);
  const before_ = extractions();
  try {
    await rejectsWith(resolveSource({ path: added, ref: 'HEAD' }), `${added} is not in HEAD`);
    assert.deepEqual(extractions(), before_);
  } finally {
    rmSync(added, { recursive: true, force: true });
  }
});

test('outside git: no commit; --ref is rejected', async () => {
  const dir = tempDir();
  copyFixture(1, join(dir, 'ssot'));
  const source = await resolveSource({ path: join(dir, 'ssot') });
  assert.deepEqual(
    { ...source, cleanup: undefined },
    { readPath: join(dir, 'ssot'), readRoot: null, root: null, commit: null, dirty: false, ref: null, repoUrl: null, prefix: '', cleanup: undefined },
  );
  await rejectsWith(resolveSource({ path: join(dir, 'ssot'), ref: 'HEAD' }), '--ref needs the folder to be inside a git repository');
});

test('a path that does not exist is rejected', async () => {
  const missing = join(repo, 'missing');
  await rejectsWith(resolveSource({ path: missing }), `Not found: ${missing}`);
});

test('githubWebUrl: GitHub remotes', () => {
  for (const remote of [
    'https://github.com/o/r',
    'https://github.com/o/r.git',
    'https://user:token@github.com/o/r.git',
    'git@github.com:o/r.git',
    'ssh://git@github.com/o/r.git',
  ]) assert.equal(githubWebUrl(remote), 'https://github.com/o/r', remote);
});

test('ssh alias remote', () => {
  assert.equal(githubWebUrl('git@github.com-work:org/repo.git'), 'https://github.com/org/repo');
  assert.equal(githubWebUrl('ssh://git@github.com-work/org/repo.git'), 'https://github.com/org/repo');
});

test('githubWebUrl: anything else is null', () => {
  for (const remote of [
    'git@gitlab.com:o/r.git',
    'https://gitlab.com/o/r.git',
    'https://github.com.example.com/o/r.git',
    'https://github.com/o',
    'https://github.com/o/r/extra',
    '/home/me/github.com/o/r',
    '',
  ]) assert.equal(githubWebUrl(remote), null, remote);
});

test('a _SPEC.md whose specs/ parent lies above the repository: discovery keeps to the import root', async () => {
  const outer = tempDir();
  copyFixture(1, outer);
  const inner = join(outer, 'specs', 'sc0101');
  await init(inner);
  await commitAll(inner, 'one screen');
  const file = join(inner, 'sc0101_SPEC.md');
  const source = await resolveSource({ path: file });
  assert.equal(source.prefix, '');
  assert.equal(source.readRoot, inner);
  const found = discoverSpecFolder(source.readPath, { root: source.readRoot });
  assert.equal(found.root, inner);
  // Without the root, discovery walks up past the repository.
  assert.equal(discoverSpecFolder(file).root, outer);
});
