// linkCommandsWindows writes .cmd and sh shims. Directories are temp directories; env.PATH is
// joined with ';' as Windows does.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homePaths } from '../lib/paths.mjs';
import { runtimeScript } from '../lib/self-install.mjs';
import { linkCommands, linkMessages } from '../lib/shortcuts.mjs';
import { linkCommandsWindows } from '../lib/shortcuts-win.mjs';

const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function machine(homeName = '.canonspec') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ss-win-')));
  roots.push(root);
  const paths = homePaths(join(root, homeName));
  const appdata = join(root, 'AppData', 'Roaming');
  const npmDir = join(appdata, 'npm');
  mkdirSync(npmDir, { recursive: true });
  const nodeDir = join(root, 'node');
  mkdirSync(nodeDir, { recursive: true });
  return { root, paths, appdata, npmDir, nodeDir, execPath: join(nodeDir, 'node.exe') };
}

test('writes cmd and sh shims into %APPDATA%\\npm when it is on PATH', () => {
  const m = machine();
  const env = { APPDATA: m.appdata, PATH: ['C:\\Windows', m.npmDir.toUpperCase() + '/', m.npmDir].join(';') };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath });
  assert.equal(r.dir, m.npmDir);
  assert.deepEqual(r.linked, ['canonspec', 'cspec']);
  assert.deepEqual(r.skipped, []);
  const script = runtimeScript(m.paths);
  for (const name of ['canonspec', 'cspec']) {
    const cmd = readFileSync(join(m.npmDir, `${name}.cmd`), 'utf8');
    assert.equal(cmd, `@echo off\r\nrem canonspec-shim: ${m.paths.home}\r\nnode "${script}" %*\r\n`);
    const sh = readFileSync(join(m.npmDir, name), 'utf8');
    assert.equal(sh, `#!/bin/sh\n# canonspec-shim: ${m.paths.home}\nexec node "${script.replace(/\\/g, '/')}" "$@"\n`);
  }
  // A second run changes nothing and links nothing.
  const again = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath });
  assert.deepEqual(again.linked, ['canonspec', 'cspec']);
});

test('a shim that is not ours is skipped with a reason', () => {
  const m = machine();
  const mine = join(m.npmDir, 'canonspec.cmd');
  writeFileSync(mine, '@echo off\r\necho hi\r\n');
  const env = { APPDATA: m.appdata, PATH: m.npmDir };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath });
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0].name, 'canonspec');
  assert.match(r.skipped[0].reason, /is another program/);
  assert.equal(readFileSync(mine, 'utf8'), '@echo off\r\necho hi\r\n');
  assert.ok(r.linked.includes('cspec'));
});

test('a shim with the marker is rewritten when its text differs', () => {
  const m = machine();
  writeFileSync(join(m.npmDir, 'cspec.cmd'), '@echo off\r\nrem canonspec-shim: elsewhere\r\nnode "old" %*\r\n');
  const env = { APPDATA: m.appdata, PATH: m.npmDir };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath });
  assert.ok(r.linked.includes('cspec'));
  assert.match(readFileSync(join(m.npmDir, 'cspec.cmd'), 'utf8'), /runtime/);
});

test('the shim quotes a script path with spaces', () => {
  const m = machine('my canon home');
  const env = { APPDATA: m.appdata, PATH: m.npmDir };
  linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath });
  const cmd = readFileSync(join(m.npmDir, 'cspec.cmd'), 'utf8');
  assert.ok(cmd.includes(`node "${runtimeScript(m.paths)}" %*`));
  assert.ok(runtimeScript(m.paths).includes(' '));
});

test('falls back to the directory of node when APPDATA\\npm is not on PATH', () => {
  const m = machine();
  const env = { APPDATA: m.appdata, PATH: m.nodeDir };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath });
  assert.equal(r.dir, m.nodeDir);
});

test('no directory on PATH gives the node hint', () => {
  const m = machine();
  const env = { APPDATA: m.appdata, PATH: 'C:\\Windows;C:\\nowhere' };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath });
  assert.equal(r.dir, null);
  assert.equal(r.hint, `node "${runtimeScript(m.paths)}"`);
  assert.deepEqual(r.linked, []);
});

test('linkCommands delegates on win32, only for the runtime install', () => {
  const m = machine();
  const env = { APPDATA: m.appdata, PATH: m.npmDir };
  const skip = linkCommands({ paths: m.paths, env, execPath: m.execPath, platform: 'win32', fromRuntime: false });
  assert.deepEqual(skip, { dir: null, linked: [], skipped: [], hint: null });
  const r = linkCommands({ paths: m.paths, env, execPath: m.execPath, platform: 'win32', fromRuntime: true, uid: 0 });
  assert.deepEqual(r.linked, ['canonspec', 'cspec']);
});

test('linkMessages shows the Windows hint', () => {
  const hint = 'node "C:\\x\\canonspec.mjs"';
  const lines = linkMessages({ hint }, { setup: true, platform: 'win32' });
  assert.deepEqual(lines, [`To run canonspec from any terminal, use: ${hint} (for example: ${hint} status)`]);
});
