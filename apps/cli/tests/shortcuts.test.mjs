// linkCommands puts `screen-spec` and `sspec` on PATH. Every directory here is a temp directory:
// the tests pass `home`, `env.PATH` and `execPath` pointing into one, so the real ~/.local/bin,
// /opt/homebrew/bin and /usr/local/bin are never on the PATH a test passes, and never written.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as realFs from 'node:fs';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { homePaths } from '../lib/paths.mjs';
import { linkCommands, linkMessages } from '../lib/shortcuts.mjs';

const roots = [];
after(() => {
  for (const r of roots) {
    try {
      chmodSync(join(r, 'home', '.local', 'bin'), 0o755);
    } catch {}
    rmSync(r, { recursive: true, force: true });
  }
});

/** A temp machine: <root>/home with a machine-wide install under home/.screen-spec/runtime, and a
 * Node at <root>/node/bin/node. Nothing else exists until a test makes it. */
function machine() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ss-links-')));
  roots.push(root);
  const home = join(root, 'home');
  const paths = homePaths(join(home, '.screen-spec'));
  const binDir = join(paths.runtime, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, 'screen-spec'), '#!/bin/sh\n', { mode: 0o755 });
  symlinkSync('screen-spec', join(binDir, 'sspec'));
  const nodeBin = join(root, 'node', 'bin');
  mkdirSync(nodeBin, { recursive: true });
  const dirs = { local: join(home, '.local', 'bin'), bin: join(home, 'bin'), node: nodeBin };
  return {
    root,
    home,
    paths,
    dirs,
    target: join(binDir, 'screen-spec'),
    make: (...names) => names.forEach((n) => mkdirSync(dirs[n], { recursive: true })),
    run: (pathDirs, extra = {}) =>
      linkCommands({
        paths,
        home,
        execPath: join(nodeBin, 'node'),
        env: { PATH: pathDirs.join(delimiter), SHELL: '/bin/zsh' },
        fromRuntime: true,
        ...extra,
      }),
  };
}

const isLinkTo = (file, target) => lstatSync(file).isSymbolicLink() && readlinkSync(file) === target;

test('links both names into ~/.local/bin, ahead of ~/bin and the directory of node', () => {
  const m = machine();
  m.make('local', 'bin', 'node');
  const result = m.run([m.dirs.node, m.dirs.bin, m.dirs.local]);
  assert.deepEqual(result, { dir: m.dirs.local, linked: ['screen-spec', 'sspec'], skipped: [], hint: null });
  assert.ok(isLinkTo(join(m.dirs.local, 'screen-spec'), m.target));
  assert.ok(isLinkTo(join(m.dirs.local, 'sspec'), m.target));
  assert.deepEqual(readdirSync(m.dirs.bin), []);
  assert.deepEqual(readdirSync(m.dirs.node), []);
});

test('a candidate that is not on PATH is ignored', () => {
  const m = machine();
  m.make('local', 'bin');
  const result = m.run([m.dirs.bin]);
  assert.equal(result.dir, m.dirs.bin);
  assert.deepEqual(result.linked, ['screen-spec', 'sspec']);
  assert.deepEqual(readdirSync(m.dirs.local), []);
});

test('PATH entries count by their real path', () => {
  const m = machine();
  m.make('local');
  const alias = join(m.root, 'alias-to-local');
  symlinkSync(m.dirs.local, alias);
  const result = m.run([`${alias}/`]);
  assert.equal(result.dir, m.dirs.local);
  assert.deepEqual(result.linked, ['screen-spec', 'sspec']);
});

test('a missing or read-only directory on PATH is passed over, and never created', { skip: process.getuid?.() === 0 ? 'root can write anywhere' : false }, () => {
  const m = machine();
  m.make('node');
  // ~/.local/bin and ~/bin are on PATH but do not exist.
  let result = m.run([m.dirs.local, m.dirs.bin, m.dirs.node]);
  assert.equal(result.dir, m.dirs.node);
  assert.equal(existsSync(m.dirs.local), false);
  assert.equal(existsSync(m.dirs.bin), false);

  const n = machine();
  n.make('local', 'bin');
  chmodSync(n.dirs.local, 0o555);
  result = n.run([n.dirs.local, n.dirs.bin]);
  assert.equal(result.dir, n.dirs.bin);
  chmodSync(n.dirs.local, 0o755);
  assert.deepEqual(readdirSync(n.dirs.local), []);
});

test('a second run links nothing and reports nothing: both are in place', () => {
  const m = machine();
  m.make('local');
  m.run([m.dirs.local]);
  const again = m.run([m.dirs.local]);
  assert.deepEqual(again, { dir: m.dirs.local, linked: [], skipped: [], hint: null });
  assert.deepEqual(linkMessages(again), []);
});

test('a link to the same file by another path counts as in place', () => {
  const m = machine();
  m.make('local');
  const other = join(m.paths.runtime, 'node_modules', '.bin', 'sspec');
  symlinkSync(other, join(m.dirs.local, 'sspec'));
  const result = m.run([m.dirs.local]);
  assert.deepEqual(result.linked, ['screen-spec']);
  assert.deepEqual(result.skipped, []);
  assert.equal(readlinkSync(join(m.dirs.local, 'sspec')), other);
});

test('replaces a dangling link and a link into another .screen-spec/runtime', () => {
  const m = machine();
  m.make('local');
  const oldHome = join(m.root, 'old', '.screen-spec', 'runtime', 'node_modules', '.bin');
  mkdirSync(oldHome, { recursive: true });
  writeFileSync(join(oldHome, 'screen-spec'), '#!/bin/sh\n', { mode: 0o755 });
  symlinkSync(join(oldHome, 'screen-spec'), join(m.dirs.local, 'sspec'));
  symlinkSync(join(m.root, 'gone', 'screen-spec'), join(m.dirs.local, 'screen-spec'));
  const result = m.run([m.dirs.local]);
  assert.deepEqual(result.linked, ['screen-spec', 'sspec']);
  assert.deepEqual(result.skipped, []);
  assert.ok(isLinkTo(join(m.dirs.local, 'screen-spec'), m.target));
  assert.ok(isLinkTo(join(m.dirs.local, 'sspec'), m.target));
  assert.deepEqual(readdirSync(m.dirs.local).sort(), ['screen-spec', 'sspec']);
});

test('never touches a regular file or a link to another program', () => {
  const m = machine();
  m.make('local');
  writeFileSync(join(m.dirs.local, 'screen-spec'), 'npm -g screen-spec\n', { mode: 0o755 });
  const tool = join(m.root, 'tools', 'sspec');
  mkdirSync(join(m.root, 'tools'));
  writeFileSync(tool, 'another sspec\n', { mode: 0o755 });
  symlinkSync(tool, join(m.dirs.local, 'sspec'));
  const result = m.run([m.dirs.local]);
  assert.equal(result.dir, m.dirs.local);
  assert.deepEqual(result.linked, []);
  assert.deepEqual(result.skipped.map((s) => s.name), ['screen-spec', 'sspec']);
  for (const s of result.skipped) assert.match(s.reason, /\S/);
  assert.equal(readFileSync(join(m.dirs.local, 'screen-spec'), 'utf8'), 'npm -g screen-spec\n');
  assert.equal(readlinkSync(join(m.dirs.local, 'sspec')), tool);
  assert.equal(result.hint, null);
});

test('no eligible directory: a one-line hint for the shell, nothing written', () => {
  const m = machine();
  m.make('local', 'bin', 'node'); // all exist, none on PATH
  const pathDirs = [join(m.root, 'elsewhere')];
  const alias = 'alias sspec=~/.screen-spec/runtime/node_modules/.bin/screen-spec';
  const cases = [
    [{ SHELL: '/bin/zsh' }, 'darwin', `echo '${alias}' >> ~/.zshrc`],
    [{ SHELL: '/usr/bin/zsh' }, 'linux', `echo '${alias}' >> ~/.zshrc`],
    [{ SHELL: '/bin/bash' }, 'linux', `echo '${alias}' >> ~/.bashrc`],
    [{ SHELL: '/bin/bash' }, 'darwin', `echo '${alias}' >> ~/.bash_profile`],
    [{ SHELL: '/usr/bin/fish' }, 'linux', alias],
    [{}, 'linux', alias],
  ];
  for (const [shell, platform, hint] of cases) {
    const result = m.run(pathDirs, { env: { PATH: pathDirs.join(delimiter), ...shell }, platform });
    assert.deepEqual(result, { dir: null, linked: [], skipped: [], hint }, `${shell.SHELL} on ${platform}`);
  }
  for (const d of Object.values(m.dirs)) assert.deepEqual(readdirSync(d), []);
  assert.match(linkMessages(m.run(pathDirs))[0], /^To type "sspec" anywhere, run this once: echo /);
});

test('the runtime\'s own .bin already on PATH needs no link and no hint', () => {
  const m = machine();
  const result = m.run([join(m.paths.runtime, 'node_modules', '.bin')]);
  assert.deepEqual(result, { dir: join(m.paths.runtime, 'node_modules', '.bin'), linked: [], skipped: [], hint: null });
});

test('not running from the machine-wide install: nothing is touched', () => {
  const m = machine();
  m.make('local');
  // No fromRuntime: the real check runs, and this checkout is not under the temp runtime.
  const result = linkCommands({
    paths: m.paths,
    home: m.home,
    execPath: join(m.dirs.node, 'node'),
    env: { PATH: m.dirs.local, SHELL: '/bin/zsh' },
  });
  assert.deepEqual(result, { dir: null, linked: [], skipped: [], hint: null });
  assert.deepEqual(readdirSync(m.dirs.local), []);
});

test('a filesystem error is reported, never thrown', () => {
  const m = machine();
  m.make('local');
  const fs = {
    ...realFs,
    symlinkSync() {
      throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
    },
  };
  const result = m.run([m.dirs.local], { fs });
  assert.deepEqual(result.linked, []);
  assert.deepEqual(result.skipped.map((s) => s.name), ['screen-spec', 'sspec']);
  assert.match(result.skipped[0].reason, /EACCES/);

  const broken = { ...realFs, realpathSync: () => { throw new Error('boom'); } };
  assert.doesNotThrow(() => m.run([m.dirs.local], { fs: broken }));
});

test('linkMessages: one line for what changed, nothing when all was in place', () => {
  assert.deepEqual(linkMessages({ dir: '/x', linked: [], skipped: [], hint: null }), []);
  assert.deepEqual(linkMessages({ dir: null, linked: [], skipped: [], hint: null }), []);
  const both = linkMessages({ dir: '/x', linked: ['screen-spec', 'sspec'], skipped: [], hint: null });
  assert.equal(both.length, 1);
  assert.match(both[0], /"sspec" \(short for screen-spec\)/);
  assert.match(both[0], /"sspec status"/);
  const longOnly = linkMessages({ dir: '/x', linked: ['screen-spec'], skipped: [{ name: 'sspec', reason: '/x/sspec is another program' }], hint: null });
  assert.equal(longOnly.length, 2);
  assert.match(longOnly[0], /"screen-spec status"/);
  assert.doesNotMatch(longOnly[0], /"sspec/);
  assert.match(longOnly[1], /sspec.*\/x\/sspec is another program/);
});
