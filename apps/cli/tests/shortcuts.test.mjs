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
  const [line] = linkMessages(m.run(pathDirs));
  assert.match(line, /^To type "sspec" anywhere, run this once, then open a new terminal: echo '[^']+' >> ~\/\.zshrc$/);
  // `start` stays quiet about it; init and serve say it.
  assert.deepEqual(linkMessages(m.run(pathDirs), { setup: false }), []);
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
  const longOnly = { dir: '/x', linked: ['screen-spec'], skipped: [{ name: 'sspec', reason: '/x/sspec is another program' }], hint: null };
  const lines = linkMessages(longOnly);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /"screen-spec status"/);
  assert.doesNotMatch(lines[0], /"sspec/);
  assert.match(lines[1], /sspec.*\/x\/sspec is another program/);
  // Without `setup` (start): only what was linked, never skips or hints.
  assert.deepEqual(linkMessages(longOnly, { setup: false }), [lines[0]]);
  assert.deepEqual(linkMessages({ dir: null, linked: [], skipped: [], hint: 'alias sspec=/x' }, { setup: false }), []);
  assert.match(linkMessages({ dir: null, linked: [], skipped: [], hint: 'alias sspec=/x' })[0], /, then open a new terminal: alias sspec=\/x$/);
});

// ---- review fixes: ownership, custom homes, root, concurrent runs --------------------------------

test('as root, links nothing and gives no hint', () => {
  const m = machine();
  m.make('local');
  assert.deepEqual(m.run([m.dirs.local], { uid: 0 }), { dir: null, linked: [], skipped: [], hint: null });
  assert.deepEqual(m.run([join(m.root, 'elsewhere')], { uid: 0 }), { dir: null, linked: [], skipped: [], hint: null });
  assert.deepEqual(readdirSync(m.dirs.local), []);
});

test('a link of ours that belongs to another user is left alone', () => {
  const m = machine();
  m.make('local');
  symlinkSync(join(m.root, 'gone', 'screen-spec'), join(m.dirs.local, 'screen-spec'));
  const old = join(m.root, 'old', '.screen-spec', 'runtime', 'node_modules', '.bin');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'screen-spec'), '#!/bin/sh\n');
  symlinkSync(join(old, 'screen-spec'), join(m.dirs.local, 'sspec'));
  // The links are this user's; another uid makes them someone else's.
  const result = m.run([m.dirs.local], { uid: process.getuid() + 1 });
  assert.deepEqual(result.linked, []);
  assert.deepEqual(result.skipped.map((s) => s.name), ['screen-spec', 'sspec']);
  for (const s of result.skipped) assert.match(s.reason, /another user/);
  assert.equal(readlinkSync(join(m.dirs.local, 'screen-spec')), join(m.root, 'gone', 'screen-spec'));
  assert.equal(readlinkSync(join(m.dirs.local, 'sspec')), join(old, 'screen-spec'));
});

test('a link whose target cannot be checked (EACCES) is someone else\'s: left alone', () => {
  const m = machine();
  m.make('local');
  const other = join(m.root, 'other', '.screen-spec', 'runtime', 'node_modules', '.bin', 'screen-spec');
  const link = join(m.dirs.local, 'sspec');
  symlinkSync(other, link);
  const fs = {
    ...realFs,
    realpathSync(p, ...rest) {
      if (p === link) throw Object.assign(new Error(`EACCES: permission denied, realpath '${p}'`), { code: 'EACCES' });
      return realFs.realpathSync(p, ...rest);
    },
  };
  const result = m.run([m.dirs.local], { fs });
  assert.deepEqual(result.linked, ['screen-spec']);
  assert.deepEqual(result.skipped.map((s) => s.name), ['sspec']);
  assert.match(result.skipped[0].reason, /EACCES/);
  assert.equal(readlinkSync(link), other);
});

test('a link broken by a file in its path (ENOTDIR) counts as dangling and is replaced', () => {
  const m = machine();
  m.make('local');
  writeFileSync(join(m.root, 'plain-file'), 'x');
  symlinkSync(join(m.root, 'plain-file', 'screen-spec'), join(m.dirs.local, 'sspec'));
  const result = m.run([m.dirs.local]);
  assert.deepEqual(result.linked, ['screen-spec', 'sspec']);
  assert.ok(isLinkTo(join(m.dirs.local, 'sspec'), m.target));
});

/** A live install at <runtime>, as npm lays it out. */
function liveInstall(runtime) {
  const pkgBin = join(runtime, 'node_modules', 'screen-spec', 'bin');
  mkdirSync(pkgBin, { recursive: true });
  writeFileSync(join(pkgBin, 'screen-spec.mjs'), '#!/usr/bin/env node\n', { mode: 0o755 });
  const binDir = join(runtime, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  for (const name of ['screen-spec', 'sspec']) symlinkSync('../screen-spec/bin/screen-spec.mjs', join(binDir, name));
  return binDir;
}

test('a custom SCREEN_SPEC_HOME takes over the links of the default one', () => {
  const m = machine();
  m.make('local');
  const defaultBin = liveInstall(join(m.home, '.screen-spec-default', '.screen-spec', 'runtime'));
  symlinkSync(join(defaultBin, 'screen-spec'), join(m.dirs.local, 'screen-spec'));
  symlinkSync(join(defaultBin, 'sspec'), join(m.dirs.local, 'sspec'));
  const custom = homePaths(join(m.root, 'srv', 'ss'));
  const customBin = liveInstall(custom.runtime);
  const result = m.run([m.dirs.local], { paths: custom });
  assert.deepEqual(result.linked, ['screen-spec', 'sspec']);
  assert.ok(isLinkTo(join(m.dirs.local, 'sspec'), join(customBin, 'screen-spec')));
});

test('the default home takes over the links of a custom SCREEN_SPEC_HOME (by link text or by target)', () => {
  const m = machine();
  m.make('local');
  const customBin = liveInstall(join(m.root, 'srv', 'ss', 'runtime'));
  // By link text: .../runtime/node_modules/.bin/sspec.
  symlinkSync(join(customBin, 'sspec'), join(m.dirs.local, 'sspec'));
  // By target: a link straight at the package's bin script.
  symlinkSync(join(m.root, 'srv', 'ss', 'runtime', 'node_modules', 'screen-spec', 'bin', 'screen-spec.mjs'), join(m.dirs.local, 'screen-spec'));
  const result = m.run([m.dirs.local]);
  assert.deepEqual(result.linked, ['screen-spec', 'sspec']);
  assert.deepEqual(result.skipped, []);
  assert.ok(isLinkTo(join(m.dirs.local, 'screen-spec'), m.target));
  assert.ok(isLinkTo(join(m.dirs.local, 'sspec'), m.target));
});

test('an npm -g screen-spec (lib/node_modules, no runtime) is left alone', () => {
  const m = machine();
  m.make('local');
  const global = join(m.root, 'usr', 'lib', 'node_modules', 'screen-spec', 'bin');
  mkdirSync(global, { recursive: true });
  writeFileSync(join(global, 'screen-spec.mjs'), '#!/usr/bin/env node\n');
  symlinkSync(join(global, 'screen-spec.mjs'), join(m.dirs.local, 'screen-spec'));
  const result = m.run([m.dirs.local]);
  assert.deepEqual(result.linked, ['sspec']);
  assert.deepEqual(result.skipped.map((s) => s.name), ['screen-spec']);
  assert.equal(readlinkSync(join(m.dirs.local, 'screen-spec')), join(global, 'screen-spec.mjs'));
});

test('another run that linked first (EEXIST) is in place, not a failure', () => {
  const m = machine();
  m.make('local');
  const fs = {
    ...realFs,
    symlinkSync(target, link) {
      // The other run gets there between our check and our link.
      realFs.symlinkSync(target, link);
      throw Object.assign(new Error(`EEXIST: file already exists, symlink '${target}' -> '${link}'`), { code: 'EEXIST' });
    },
  };
  const result = m.run([m.dirs.local], { fs });
  assert.deepEqual(result, { dir: m.dirs.local, linked: [], skipped: [], hint: null });
  assert.ok(isLinkTo(join(m.dirs.local, 'sspec'), m.target));

  // EEXIST from something that is not ours is still reported.
  const n = machine();
  n.make('local');
  const foreign = {
    ...realFs,
    symlinkSync(target, link) {
      writeFileSync(link, 'someone else\n');
      throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
    },
  };
  const other = n.run([n.dirs.local], { fs: foreign });
  assert.deepEqual(other.skipped.map((s) => s.name), ['screen-spec', 'sspec']);
});
