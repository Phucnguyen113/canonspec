// linkCommandsWindows writes .cmd and sh shims. Directories are temp directories; env.PATH is
// joined with ';' as Windows does.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { homePaths } from '../lib/paths.mjs';
import { runtimeScript } from '../lib/self-install.mjs';
import { linkCommands, linkMessages } from '../lib/shortcuts.mjs';
import { linkCommandsWindows, readUserPathWindows } from '../lib/shortcuts-win.mjs';

const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

// The saved user Path in the registry; empty unless a test sets one.
const noUserPath = () => '';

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
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: noUserPath });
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
  const again = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: noUserPath });
  assert.deepEqual(again.linked, ['canonspec', 'cspec']);
});

test('a shim that is not ours is skipped with a reason', () => {
  const m = machine();
  const mine = join(m.npmDir, 'canonspec.cmd');
  writeFileSync(mine, '@echo off\r\necho hi\r\n');
  const env = { APPDATA: m.appdata, PATH: m.npmDir };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: noUserPath });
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
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: noUserPath });
  assert.ok(r.linked.includes('cspec'));
  assert.match(readFileSync(join(m.npmDir, 'cspec.cmd'), 'utf8'), /runtime/);
});

test('the shim quotes a script path with spaces', () => {
  const m = machine('my canon home');
  const env = { APPDATA: m.appdata, PATH: m.npmDir };
  linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: noUserPath });
  const cmd = readFileSync(join(m.npmDir, 'cspec.cmd'), 'utf8');
  assert.ok(cmd.includes(`node "${runtimeScript(m.paths)}" %*`));
  assert.ok(runtimeScript(m.paths).includes(' '));
});

test('falls back to the directory of node when APPDATA\\npm is not on PATH', () => {
  const m = machine();
  const env = { APPDATA: m.appdata, PATH: m.nodeDir };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: noUserPath });
  assert.equal(r.dir, m.nodeDir);
});

test('no directory on PATH gives the node hint', () => {
  const m = machine();
  const env = { APPDATA: m.appdata, PATH: 'C:\\Windows;C:\\nowhere' };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: noUserPath });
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

// C1: the harness that runs `init --json` started before install-node.ps1 put %APPDATA%\npm on
// the user Path, so its PATH lacks the folder; the saved user Path in the registry has it.
test('a folder on the saved user Path (registry) but not on this PATH gets the shims', () => {
  const m = machine();
  const env = { APPDATA: m.appdata, PATH: 'C:\\Windows' };
  let reads = 0;
  const userPath = () => {
    reads++;
    return 'C:\\Tools;%appdata%\\npm\\;';
  };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath });
  assert.equal(r.dir, m.npmDir);
  assert.deepEqual(r.linked, ['canonspec', 'cspec']);
  assert.ok(existsSync(join(m.npmDir, 'cspec.cmd')));
  assert.equal(reads, 1);
});

test('the registry is not read when a folder on this PATH already fits', () => {
  const m = machine();
  const env = { APPDATA: m.appdata, PATH: m.npmDir };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: () => assert.fail('no registry read') });
  assert.equal(r.dir, m.npmDir);
});

// An MSI Node puts %APPDATA%\npm on the user Path, but the folder only appears with the first npm -g.
test('a folder on PATH that does not exist yet is created and gets the shims', () => {
  const m = machine();
  rmSync(m.npmDir, { recursive: true });
  const env = { APPDATA: m.appdata, PATH: `C:\\Windows;${m.npmDir}` };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: noUserPath });
  assert.equal(r.dir, m.npmDir);
  assert.deepEqual(r.linked, ['canonspec', 'cspec']);
  assert.ok(existsSync(join(m.npmDir, 'canonspec.cmd')));
});

test('a registry that cannot be read leaves only this PATH to go on', () => {
  const m = machine();
  const env = { APPDATA: m.appdata, PATH: 'C:\\Windows' };
  const r = linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: () => null });
  assert.equal(r.dir, null);
  assert.equal(r.hint, `node "${runtimeScript(m.paths)}"`);
});

test('readUserPathWindows reads HKCU\\Environment Path through a hidden PowerShell, non-ASCII intact', () => {
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { status: 0, stdout: '"C:\\\\Users\\\\Nguy\\u1ec5n\\\\AppData\\\\Roaming\\\\npm;%USERPROFILE%\\\\bin"' };
  };
  assert.equal(readUserPathWindows({ run }), 'C:\\Users\\Nguyễn\\AppData\\Roaming\\npm;%USERPROFILE%\\bin');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'powershell.exe');
  assert.equal(calls[0].opts.windowsHide, true);
  const script = Buffer.from(calls[0].args[calls[0].args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  assert.match(script, /HKCU:\\Environment/);
  assert.match(script, /DoNotExpandEnvironmentNames/);
  assert.equal(readUserPathWindows({ run: () => ({ status: 1, stdout: '' }) }), null);
  assert.equal(readUserPathWindows({ run: () => ({ error: new Error('ENOENT') }) }), null);
});

// I2: cmd.exe reads a .cmd in the OEM code page, so a UTF-8 path under C:\Users\Nguyễn Văn A\ is
// mangled; %USERPROFILE% is expanded by cmd itself, in UTF-16.
test('a home under a non-ASCII USERPROFILE is written as %USERPROFILE% in the .cmd shim', () => {
  const m = machine();
  const profile = join(m.root, 'Nguyễn Văn A');
  const paths = homePaths(join(profile, '.canonspec'));
  const env = { APPDATA: m.appdata, PATH: m.npmDir, USERPROFILE: profile };
  const r = linkCommandsWindows({ paths, env, execPath: m.execPath, userPath: noUserPath });
  assert.deepEqual(r.linked, ['canonspec', 'cspec']);
  const rest = runtimeScript(paths).slice(profile.length);
  const cmd = readFileSync(join(m.npmDir, 'cspec.cmd'));
  assert.ok(cmd.toString('utf8').includes(`node "%USERPROFILE%${rest}" %*`), cmd.toString('utf8'));
  assert.ok(cmd.every((b) => b < 0x80), 'the .cmd shim holds only ASCII bytes');
  // The sh shim (Git Bash) reads UTF-8 and keeps the literal path, with forward slashes.
  assert.ok(readFileSync(join(m.npmDir, 'cspec'), 'utf8').includes(runtimeScript(paths).replace(/\\/g, '/')));
});

test('a % in a literal script path is doubled in the .cmd shim', () => {
  const m = machine('100%canon');
  const env = { APPDATA: m.appdata, PATH: m.npmDir, USERPROFILE: 'C:\\Users\\someone-else' };
  linkCommandsWindows({ paths: m.paths, env, execPath: m.execPath, userPath: noUserPath });
  const cmd = readFileSync(join(m.npmDir, 'cspec.cmd'), 'utf8');
  assert.ok(cmd.includes(`node "${runtimeScript(m.paths).replace(/%/g, '%%')}" %*`), cmd);
});
