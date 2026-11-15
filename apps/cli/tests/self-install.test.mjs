import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homePaths } from '../lib/paths.mjs';
import { isNpmPackage, readInstalledVersion, selfInstallForInit } from '../lib/self-install.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const cliRoot = join(here, '..');
const VERSION = '0.2.0';

const dirs = [];
const tempDir = (prefix) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// A spawnSync stand-in: npm exits `npmCode`, the runtime's screen-spec exits `childCode`.
function fakeRun({ npmCode = 0, childCode = 0 } = {}) {
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { status: cmd === 'npm' ? npmCode : childCode };
  };
  return { calls, run };
}

function setup({ run = fakeRun(), installedVersion = null, npmPackage = true, fromRuntime = false, json = false, env = {} } = {}) {
  const paths = homePaths(join(tempDir('ss-selfinst-'), '.screen-spec'));
  const out = [];
  const err = [];
  const options = {
    paths,
    version: VERSION,
    argv: ['init', ...(json ? ['--json'] : [])],
    json,
    run: run.run,
    fromRuntime,
    npmPackage,
    installedVersion,
    env,
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
  };
  return { paths, options, calls: run.calls, out, err };
}

const binOf = (paths) => join(paths.runtime, 'node_modules', '.bin', 'screen-spec');

test('an npm copy installs itself into runtime/, then runs init from there with the same args', () => {
  const s = setup({ run: fakeRun({ childCode: 5 }) });
  const code = selfInstallForInit(s.options);
  assert.equal(code, 5);
  assert.equal(s.calls.length, 2);
  const [npm, child] = s.calls;
  assert.equal(npm.cmd, 'npm');
  assert.deepEqual(npm.args, ['install', '--prefix', s.paths.runtime, `screen-spec@${VERSION}`]);
  assert.equal(npm.opts.stdio, 'inherit');
  assert.equal(child.cmd, binOf(s.paths));
  assert.deepEqual(child.args, ['init']);
  assert.equal(child.opts.stdio, 'inherit');
  assert.equal(child.opts.env.SCREEN_SPEC_HOME, s.paths.home);
  assert.equal(s.out.length, 1);
  assert.match(s.out[0], new RegExp(`^Installing screen-spec ${VERSION} for this machine in .*runtime \\(one time, a few minutes\\)`));
  assert.deepEqual(s.err, []);
});

test('the same version already in runtime/: no npm, init runs from there', () => {
  const s = setup({ run: fakeRun({ childCode: 0 }), installedVersion: VERSION });
  assert.equal(selfInstallForInit(s.options), 0);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].cmd, binOf(s.paths));
  assert.deepEqual(s.calls[0].args, ['init']);
  assert.deepEqual(s.out, []);
});

test('a newer version in runtime/ is never downgraded', () => {
  const s = setup({ installedVersion: '0.3.1' });
  assert.equal(selfInstallForInit(s.options), 0);
  assert.equal(s.calls.some((c) => c.cmd === 'npm'), false);
  assert.equal(s.calls[0].cmd, binOf(s.paths));
});

test('an older version in runtime/ is upgraded to this one', () => {
  const s = setup({ installedVersion: '0.1.9' });
  selfInstallForInit(s.options);
  assert.deepEqual(s.calls[0].args, ['install', '--prefix', s.paths.runtime, `screen-spec@${VERSION}`]);
});

test('a dev checkout (not in node_modules) does nothing new', () => {
  const s = setup({ npmPackage: false });
  assert.equal(selfInstallForInit(s.options), null);
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.out, []);
});

test('the machine-wide install itself does nothing new', () => {
  const s = setup({ fromRuntime: true });
  assert.equal(selfInstallForInit(s.options), null);
  assert.deepEqual(s.calls, []);
});

test('npm failing: one sentence with its exit status and the command to run by hand; init does not run', () => {
  const s = setup({ run: fakeRun({ npmCode: 3 }) });
  assert.throws(
    () => selfInstallForInit(s.options),
    (err) => {
      assert.match(err.message, /exit 3/);
      assert.ok(err.message.includes(`npm install --prefix ${s.paths.runtime} screen-spec@${VERSION}`), err.message);
      assert.equal(err.message.split('\n').length, 1);
      return true;
    },
  );
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].cmd, 'npm');
});

test('--json: npm writes to stderr, the progress line goes to stderr, the child keeps stdout', () => {
  const s = setup({ json: true });
  assert.equal(selfInstallForInit(s.options), 0);
  const [npm, child] = s.calls;
  assert.deepEqual(npm.opts.stdio, ['ignore', 2, 2]);
  assert.deepEqual(child.args, ['init', '--json']);
  assert.equal(child.opts.stdio, 'inherit');
  assert.deepEqual(s.out, []);
  assert.equal(s.err.length, 1);
  assert.match(s.err[0], /^Installing screen-spec/);
});

test('SCREEN_SPEC_INSTALL_SPEC (tests only) replaces what npm installs', () => {
  const s = setup({ env: { SCREEN_SPEC_INSTALL_SPEC: '/tmp/screen-spec-0.2.0.tgz' } });
  selfInstallForInit(s.options);
  assert.deepEqual(s.calls[0].args, ['install', '--prefix', s.paths.runtime, '/tmp/screen-spec-0.2.0.tgz']);
});

test('isNpmPackage: a package inside node_modules/screen-spec, not this checkout', () => {
  assert.equal(isNpmPackage(), false);
  assert.equal(isNpmPackage('/home/a/.npm/_npx/0123abcd/node_modules/screen-spec/lib'), true);
  assert.equal(isNpmPackage('/usr/local/lib/node_modules/screen-spec/lib'), true);
  assert.equal(isNpmPackage('/home/a/src/Screen-spec/apps/cli/lib'), false);
  assert.equal(isNpmPackage('/home/a/node_modules/other/lib'), false);
});

test('readInstalledVersion: the version in runtime/, or null', () => {
  const paths = homePaths(join(tempDir('ss-selfinst-'), '.screen-spec'));
  assert.equal(readInstalledVersion(paths), null);
  const pkgDir = join(paths.runtime, 'node_modules', 'screen-spec');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: 'screen-spec', version: '0.4.0' }));
  // A package without its command (a broken install) counts as not installed, so npm runs again.
  assert.equal(readInstalledVersion(paths), null);
  mkdirSync(dirname(binOf(paths)), { recursive: true });
  writeFileSync(binOf(paths), '');
  assert.equal(readInstalledVersion(paths), '0.4.0');
});

// End to end with a fake npm on PATH: a copy of this package laid out as npx lays it out, run as
// `screen-spec init --json`. Its stdout must be only what the runtime's screen-spec printed.
test('npx-style copy: init --json stdout is only the runtime child output', () => {
  const root = tempDir('ss-selfinst-e2e-');
  const pkg = join(root, 'npxcache', 'node_modules', 'screen-spec');
  for (const part of ['bin', 'lib', 'package.json']) cpSync(join(cliRoot, part), join(pkg, part), { recursive: true });
  const fakeBin = join(root, 'fakebin');
  mkdirSync(fakeBin);
  // The runtime's screen-spec, which npm "installs": prints its args and home as JSON.
  const childScript = join(fakeBin, 'child.mjs');
  writeFileSync(
    childScript,
    `#!${process.execPath}\nconsole.log(JSON.stringify({ child: true, args: process.argv.slice(2).join(' '), home: process.env.SCREEN_SPEC_HOME }));\n`,
  );
  chmodSync(childScript, 0o755);
  // npm: prints to stdout and stderr, then installs that child under --prefix.
  const npm = join(fakeBin, 'npm');
  writeFileSync(
    npm,
    `#!/bin/sh
echo "npm stdout noise"
echo "npm stderr noise" >&2
mkdir -p "$3/node_modules/.bin"
cp "${childScript}" "$3/node_modules/.bin/screen-spec"
`,
  );
  chmodSync(npm, 0o755);
  const home = join(root, 'home');
  const ssHome = join(home, '.screen-spec');
  const r = spawnSync(process.execPath, [join(pkg, 'bin', 'screen-spec.mjs'), 'init', '--json'], {
    env: { PATH: `${fakeBin}:${process.env.PATH}`, HOME: home, SCREEN_SPEC_HOME: ssHome },
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { child: true, args: 'init --json', home: ssHome });
  assert.match(r.stderr, /Installing screen-spec/);
  assert.match(r.stderr, /npm stdout noise/);
  });
