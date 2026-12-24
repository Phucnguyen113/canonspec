import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CADDY_VERSION } from '../lib/caddy.mjs';
import { openBrowser, parseArgs, runStart, runUi, runUpgrade, uiCallbackPath, UsageError } from '../lib/commands.mjs';
import { homePaths } from '../lib/paths.mjs';
import { serverStatus } from '../lib/server-control.mjs';
import { acquireLock, ensurePrivateDirs, writeState } from '../lib/state.mjs';
import { writeTeamConfig } from '../lib/team-config.mjs';
import { assertMode } from './helpers/mode.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const bin = join(here, '..', 'bin', 'canonspec.mjs');
const built = existsSync(join(here, '..', 'dist', 'build.json'));
const skipBuilt = built ? false : 'apps/cli/dist/build.json is missing; run "pnpm --filter canonspec build"';

const home = mkdtempSync(join(tmpdir(), 'ss-cmd-'));
const env = { PATH: process.env.PATH, HOME: process.env.HOME, CANONSPEC_HOME: home, CANONSPEC_SKIP_BROWSER: '1' };
const run = (...args) => spawnSync(process.execPath, [bin, ...args], { env, encoding: 'utf8', timeout: 170_000 });
const json = (result) => {
  assert.equal(result.status, 0, `exit ${result.status}: ${result.stderr}`);
  return JSON.parse(result.stdout);
};

after(() => {
  run('stop');
  rmSync(home, { recursive: true, force: true });
});

test('unknown command prints usage and exits 1', () => {
  const r = run('frobnicate');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage: canonspec/);
});

// The guard in bin/ runs before anything else loads; a preload stands in for another Node.
const asNode = (version) =>
  spawnSync(
    process.execPath,
    ['--import', `data:text/javascript,Object.defineProperty(process.versions,'node',{value:'${version}'})`, bin, 'version'],
    { env, encoding: 'utf8' },
  );

test('refuses Node older than 22.12 and names the running version', () => {
  for (const version of ['22.11.0', '21.7.3', '20.18.0']) {
    const r = asNode(version);
    assert.equal(r.status, 1, version);
    assert.ok(r.stderr.startsWith(`canonspec needs Node 22.12 or newer, but it was started with Node ${version} (`), `${version}: ${r.stderr}`);
  }
});

test('runs on Node 22.12 and newer', () => {
  for (const version of ['22.12.0', '23.0.0', '24.1.0']) {
    const r = asNode(version);
    assert.equal(r.status, 0, `${version}: ${r.stderr}`);
  }
});

test('version prints the package version', () => {
  const r = run('version');
  assert.equal(r.status, 0);
  assert.match(r.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test('status --json reports not running before any start', () => {
  assert.equal(json(run('status', '--json')).running, false);
});

test('init --json prints url and version and is idempotent', { skip: skipBuilt }, () => {
  const first = json(run('init', '--json'));
  assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.match(first.version, /^\d+\.\d+\.\d+/);
  // A checkout is not the machine-wide install: it links nothing anywhere.
  assert.deepEqual(first.commands, { dir: null, linked: [], skipped: [], hint: null });
  const second = json(run('init', '--json'));
  assert.deepEqual(second, first);
});

test('project create then project list returns it', { skip: skipBuilt }, () => {
  const created = json(run('project', 'create', 'Cmd Test', '--json'));
  assert.equal(created.name, 'Cmd Test');
  assert.ok(created.id);
  const listed = json(run('project', 'list', '--json'));
  assert.ok(listed.projects.some((p) => p.id === created.id && p.name === 'Cmd Test'));
});

test('ui prints the address that signs this browser in', { skip: skipBuilt }, async () => {
  const r = run('ui');
  assert.equal(r.status, 0, r.stderr);
  const { port, uiToken } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
  assert.ok(uiToken);
  assert.equal(r.stdout.trim(), `http://127.0.0.1:${port}/api/local-session?token=${uiToken}`);
  const res = await fetch(r.stdout.trim(), { redirect: 'manual' });
  assert.equal(res.status, 303);
  assert.match(res.headers.get('set-cookie') ?? '', /^next-auth\.session-token=/);
});

test('status --json reports running after init and not running after stop', { skip: skipBuilt }, () => {
  const up = json(run('status', '--json'));
  assert.equal(up.running, true);
  assert.ok(up.port);
  run('stop');
  assert.equal(json(run('status', '--json')).running, false);
});

// ---- upgrade (in-process, npm stubbed) -----------------------------------------------------------

// A fake server (the bridge tests' fake launcher) on its own data home.
async function fakeServer(version) {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-upg-')));
  const child = spawn(process.execPath, [join(here, 'fixtures', 'fake-launcher.mjs')], {
    env: { PATH: process.env.PATH, CANONSPEC_HOME: paths.home, FAKE_VERSION: version, FAKE_BOOT_MS: '0' },
    stdio: 'ignore',
  });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal)));
  for (let i = 0; i < 200 && !(await serverStatus(paths)).running; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await serverStatus(paths)).version, version);
  return { paths, child, exited };
}

// This checkout stands in for the machine-wide install: lib/ lies under apps/.
const asInstalled = (paths) => ({ ...paths, runtime: realpathSync(join(here, '..', '..')) });

test('upgrade installs the latest version into the runtime and stops the running server', async () => {
  const server = await fakeServer('0.9.0');
  const paths = asInstalled(server.paths);
  const calls = [];
  const printed = [];
  try {
    await runUpgrade({
      paths,
      version: '0.9.0',
      install: (args) => (calls.push(args), { status: 0 }),
      print: (line) => printed.push(line),
    });
    assert.deepEqual(calls, [['install', '--prefix', paths.runtime, 'canonspec@latest']]);
    assert.equal(await server.exited, 0);
    assert.equal((await serverStatus(paths)).running, false);
    assert.match(printed.join('\n'), /Upgraded from 0\.9\.0/);
  } finally {
    server.child.kill('SIGTERM');
  }
});

test('windows upgrade stops the server before npm install', async () => {
  const server = await fakeServer('0.9.0');
  const paths = asInstalled(server.paths);
  const order = [];
  try {
    await runUpgrade({
      paths,
      version: '0.9.0',
      platform: 'win32',
      stop: async () => order.push('stop'),
      install: () => (order.push('install'), { status: 0 }),
      print: () => {},
    });
    assert.deepEqual(order, ['stop', 'install']);
    await assert.rejects(
      runUpgrade({
        paths,
        version: '0.9.0',
        platform: 'win32',
        stop: async () => {},
        install: () => ({ status: 1 }),
        print: () => {},
      }),
      /npm install failed \(1\); the server was stopped and the next MCP call starts the installed version again/,
    );
  } finally {
    server.child.kill('SIGTERM');
  }
});

test('macOS upgrade installs first, then stops', async () => {
  const server = await fakeServer('0.9.0');
  const paths = asInstalled(server.paths);
  const order = [];
  try {
    await runUpgrade({
      paths,
      version: '0.9.0',
      platform: 'darwin',
      stop: async () => order.push('stop'),
      install: () => (order.push('install'), { status: 0 }),
      print: () => {},
    });
    assert.deepEqual(order, ['install', 'stop']);
  } finally {
    server.child.kill('SIGTERM');
  }
});

test('a failed upgrade leaves the server running (not on Windows, which stops it first)', async () => {
  const server = await fakeServer('0.9.0');
  const paths = asInstalled(server.paths);
  try {
    await assert.rejects(
      runUpgrade({ paths, version: '0.9.0', platform: 'linux', install: () => ({ status: 1 }), print: () => {} }),
      /npm install failed \(1\); the server was left running/,
    );
    assert.equal((await serverStatus(paths)).running, true);
  } finally {
    server.child.kill('SIGTERM');
    await server.exited;
  }
});

test('upgrade outside the machine-wide install only prints the command', async () => {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-upg-')));
  const printed = [];
  await runUpgrade({
    paths,
    version: '0.9.0',
    install: () => assert.fail('must not run npm'),
    print: (line) => printed.push(line),
  });
  assert.ok(printed.join('\n').includes(`npm install --prefix ${paths.runtime} canonspec@latest`), printed.join('\n'));
});

// A team home whose runtime is this checkout, so the install step is reached.
function teamUpgrade(overrides = {}, { proxy } = {}) {
  const log = [];
  const printed = [];
  const runOpts = [];
  const paths = asInstalled(teamHome({ proxy }));
  const opts = {
    paths,
    version: '0.9.0',
    install: (args) => (log.push(['npm', ...args]), { status: 0 }),
    run: (cmd, args, o) => (log.push([cmd, ...args]), runOpts.push(o), { status: 0 }),
    waitHealthy: async ({ team, oldVersion }) => (log.push(['health', team.domain, oldVersion]), '1.0.0'),
    print: (line) => printed.push(line),
    ...overrides,
  };
  return { opts, log, printed, runOpts };
}

test('team upgrade installs, restarts the service, waits for health, then reports', async () => {
  const { opts, log, printed } = teamUpgrade();
  const code = await runUpgrade(opts);
  assert.equal(code, 0);
  assert.deepEqual(log, [
    ['npm', 'install', '--prefix', opts.paths.runtime, 'canonspec@latest'],
    ['sudo', 'systemctl', 'restart', 'canonspec-team'],
    ['health', 'spec.example.com', '0.9.0'],
  ]);
  assert.deepEqual(printed, ['Upgraded from 0.9.0 to 1.0.0; the server restarted and migrated its database.']);
});

test('team upgrade with Caddy gets the new version\'s Caddy before the restart', async () => {
  const { opts, log, runOpts } = teamUpgrade({}, { proxy: 'caddy' });
  assert.equal(await runUpgrade(opts), 0);
  const installed = join(opts.paths.runtime, 'node_modules', '.bin', 'canonspec');
  assert.deepEqual(log, [
    ['npm', 'install', '--prefix', opts.paths.runtime, 'canonspec@latest'],
    [installed, '__ensure-caddy'],
    ['sudo', 'systemctl', 'restart', 'canonspec-team'],
    ['health', 'spec.example.com', '0.9.0'],
  ]);
  assert.equal(runOpts[0].env.CANONSPEC_HOME, opts.paths.home);
});

test('team upgrade: a Caddy that cannot be downloaded leaves the server running, not restarted', async () => {
  const { opts, log } = teamUpgrade(
    {
      run: (cmd, args) => (log.push([cmd, ...args]), { status: cmd === 'sudo' ? 0 : 1 }),
      waitHealthy: async () => assert.fail('must not wait'),
    },
    { proxy: 'caddy' },
  );
  await assert.rejects(runUpgrade(opts), /Caddy .*failed \(1\); the server was left running/);
  assert.equal(log.some(([cmd]) => cmd === 'sudo'), false);
});

test('__ensure-caddy is hidden and leaves a Caddy already in place alone', () => {
  const paths = teamHome({ proxy: 'caddy' });
  const binary = join(paths.bin, `caddy-${CADDY_VERSION}`, 'caddy');
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, '#!/bin/sh\n', { mode: 0o755 });
  const r = runIn(paths, '__ensure-caddy');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(readFileSync(binary, 'utf8'), '#!/bin/sh\n');
  assert.doesNotMatch(runIn(paths, 'help').stderr, /__ensure-caddy/);
});

test('team upgrade that finds the same version says so and exits 0', async () => {
  const { opts, printed } = teamUpgrade({ waitHealthy: async () => '0.9.0' });
  assert.equal(await runUpgrade(opts), 0);
  assert.deepEqual(printed, ['Already on 0.9.0; the server restarted.']);
});

test('team upgrade: npm failure does not restart the service', async () => {
  const { opts, log } = teamUpgrade({ install: () => ({ status: 1 }) });
  await assert.rejects(runUpgrade(opts), /npm install failed \(1\)/);
  assert.deepEqual(log, []);
});

test('team upgrade: a failing restart throws naming the command', async () => {
  const { opts } = teamUpgrade({
    run: () => ({ status: 5 }),
    waitHealthy: async () => assert.fail('must not wait'),
  });
  await assert.rejects(runUpgrade(opts), /sudo systemctl restart canonspec-team failed \(5\)/);
});

test('team upgrade: a server that never answers exits 1 with the journalctl hint', async () => {
  const { opts, printed } = teamUpgrade({ waitHealthy: async () => null });
  assert.equal(await runUpgrade(opts), 1);
  assert.match(printed.join('\n'), /journalctl -u canonspec-team -n 50/);
});

test('team upgrade outside the machine-wide install only prints the command', async () => {
  const paths = teamHome();
  const printed = [];
  await runUpgrade({
    paths,
    version: '0.9.0',
    install: () => assert.fail('must not run npm'),
    run: () => assert.fail('must not restart'),
    print: (line) => printed.push(line),
  });
  assert.match(printed.join('\n'), /npm install --prefix/);
});

// ---- ui (in-process, server and browser stubbed) -------------------------------------------------

const UI_TOKEN = 'ui-token-commands-test-0123456789abcdefABCDEF';

function uiHome() {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-ui-')));
  ensurePrivateDirs(paths);
  writeState(paths, { uiToken: UI_TOKEN });
  return paths;
}

async function ui(paths, open, to) {
  const printed = [];
  const spawned = [];
  await runUi({
    paths,
    version: '0.9.0',
    open,
    to,
    ensure: async () => ({ port: 4567 }),
    spawner: (command, args) => {
      spawned.push([command, ...args]);
      return { on() { return this; }, unref() {} };
    },
    print: (line) => printed.push(line),
  });
  return { printed: printed.join('\n'), spawned };
}

const tokenUrl = `http://127.0.0.1:4567/api/local-session?token=${UI_TOKEN}`;

test('ui prints the token link and opens nothing', async () => {
  const { printed, spawned } = await ui(uiHome(), false);
  assert.equal(printed, tokenUrl);
  assert.deepEqual(spawned, []);
});

// Another OS user can read any process's argv (ps, /proc/<pid>/cmdline) for as long as the browser
// runs, and the agent's transcript gets stdout: the token goes through a private file instead.
test('ui --open opens a private redirect file; no argv and no stdout carry the token', async () => {
  const paths = uiHome();
  const file = join(paths.home, 'open-ui.html');
  const { printed, spawned } = await ui(paths, true);
  const opener = { darwin: 'open', win32: 'explorer.exe' }[process.platform] ?? 'xdg-open';
  assert.deepEqual(spawned, [[opener, file]]);
  assert.ok(!spawned.flat().join(' ').includes(UI_TOKEN));
  assert.ok(!printed.includes(UI_TOKEN), printed);
  assert.match(printed, /http:\/\/127\.0\.0\.1:4567\//);
  assertMode(file, 0o600);
  const html = readFileSync(file, 'utf8');
  assert.ok(html.includes(`<meta http-equiv="refresh" content="0;url=${tokenUrl}">`), html);
  assert.ok(html.includes(`location.replace(${JSON.stringify(tokenUrl)})`), html);
  assert.ok(html.includes(`<a href="${tokenUrl}">`), html);
});

test('ui --open replaces a world-readable redirect file instead of rewriting it in place', async () => {
  const paths = uiHome();
  const file = join(paths.home, 'open-ui.html');
  writeFileSync(file, 'old');
  chmodSync(file, 0o644);
  const before = statSync(file).ino;
  await ui(paths, true);
  assertMode(file, 0o600);
  assert.notEqual(statSync(file).ino, before);
  assert.ok(readFileSync(file, 'utf8').includes(tokenUrl));
});

// --to: the page to land on once signed in (2026-11-18-open-review-page). The agent passes the
// `url` a design push returned; only its path goes on, and /api/local-session validates it again.
test('ui --to prints the token link with the page as callbackUrl', async () => {
  const { printed, spawned } = await ui(uiHome(), false, '/en/projects/p1/screens/s1/curate?design=d1');
  assert.equal(printed, `${tokenUrl}&callbackUrl=%2Fen%2Fprojects%2Fp1%2Fscreens%2Fs1%2Fcurate%3Fdesign%3Dd1`);
  assert.deepEqual(spawned, []);
});

test('ui --open --to <app url>: the redirect file lands on that page; no stdout or argv carries the token', async () => {
  const paths = uiHome();
  const file = join(paths.home, 'open-ui.html');
  const { printed, spawned } = await ui(paths, true, 'http://127.0.0.1:4567/en/projects/p1/screens/s1/designs/d1/compare');
  const target = `${tokenUrl}&callbackUrl=%2Fen%2Fprojects%2Fp1%2Fscreens%2Fs1%2Fdesigns%2Fd1%2Fcompare`;
  assert.ok(readFileSync(file, 'utf8').includes(`location.replace(${JSON.stringify(target)})`));
  assert.ok(!spawned.flat().join(' ').includes(UI_TOKEN));
  assert.ok(!printed.includes(UI_TOKEN), printed);
  assert.match(printed, /http:\/\/127\.0\.0\.1:4567\//);
});

test('uiCallbackPath keeps only the path of any URL and never returns a protocol-relative path', () => {
  assert.equal(uiCallbackPath('/en/a?b=1#c'), '/en/a?b=1#c');
  assert.equal(uiCallbackPath('https://evil.example/x?y=1'), '/x?y=1');
  assert.equal(uiCallbackPath('//evil.example/x'), '/x');
  assert.throws(() => uiCallbackPath('/.//evil.example'), UsageError);
});

test('ui --to needs a value', () => {
  assert.throws(() => parseArgs(['--to']), /--to needs a value/);
  assert.deepEqual(parseArgs(['--open', '--to', '/en/a']).flags, { open: true, to: '/en/a' });
});

// ---- init / start: the commands on PATH (in-process, server and linking stubbed) ----------------

async function start(flags, linkResult, command = 'start') {
  const printed = [];
  const linkCalls = [];
  await runStart({
    paths: homePaths('/nonexistent-ss-home'),
    flags,
    version: '0.9.0',
    command,
    platform: 'linux', // the Windows hint is covered in shortcuts-win.test.mjs
    ensure: async () => ({ port: 4567 }),
    link: (args) => {
      linkCalls.push(args);
      return linkResult;
    },
    print: (line) => printed.push(line),
  });
  return { printed, linkCalls };
}

const NOTHING = { dir: null, linked: [], skipped: [], hint: null };
const LINKED = { dir: '/home/u/.local/bin', linked: ['canonspec', 'cspec'], skipped: [], hint: null };
const IN_PLACE = { dir: '/home/u/.local/bin', linked: [], skipped: [], hint: null };
const HINT = { ...NOTHING, hint: "echo 'alias cspec=x' >> ~/.zshrc" };
const SKIPPED = { ...IN_PLACE, skipped: [{ name: 'cspec', reason: '/home/u/.local/bin/cspec is another program' }] };
const RUNNING = 'canonspec 0.9.0 is running at http://127.0.0.1:4567/';

test('init/start text: one line about cspec when links were made, none when they were in place', async () => {
  for (const command of ['init', 'start']) {
    const made = await start({}, LINKED, command);
    assert.equal(made.linkCalls.length, 1);
    assert.equal(made.printed[0], RUNNING);
    assert.equal(made.printed.length, 2);
    assert.match(made.printed[1], /"cspec" \(short for canonspec\)/);
    for (const result of [IN_PLACE, NOTHING]) assert.deepEqual((await start({}, result, command)).printed, [RUNNING]);
  }
});

test('the hint and the skipped names print on init only, never on start', async () => {
  assert.deepEqual((await start({}, HINT, 'init')).printed, [
    RUNNING,
    "To type \"cspec\" anywhere, run this once, then open a new terminal: echo 'alias cspec=x' >> ~/.zshrc",
  ]);
  assert.equal((await start({}, SKIPPED, 'init')).printed.length, 2);
  assert.deepEqual((await start({}, HINT, 'start')).printed, [RUNNING]);
  assert.deepEqual((await start({}, SKIPPED, 'start')).printed, [RUNNING]);
});

test('init/start --json add "commands" and keep url and version', async () => {
  for (const command of ['init', 'start']) {
    for (const result of [LINKED, HINT, SKIPPED]) {
      const { printed } = await start({ json: true }, result, command);
      assert.equal(printed.length, 1);
      assert.deepEqual(JSON.parse(printed[0]), { url: 'http://127.0.0.1:4567/', version: '0.9.0', commands: result });
    }
  }
});

// A copy of this package laid out as the machine-wide install: <home>/.canonspec/runtime.
function fakeRuntime() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ss-rt-')));
  const userHome = join(root, 'home');
  const paths = homePaths(join(userHome, '.canonspec'));
  const pkg = join(paths.runtime, 'node_modules', 'canonspec');
  for (const part of ['bin', 'lib', 'package.json']) cpSync(join(here, '..', part), join(pkg, part), { recursive: true });
  const binDir = join(paths.runtime, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  symlinkSync('../canonspec/bin/canonspec.mjs', join(binDir, 'canonspec'));
  symlinkSync('../canonspec/bin/canonspec.mjs', join(binDir, 'cspec'));
  const localBin = join(userHome, '.local', 'bin');
  mkdirSync(localBin, { recursive: true });
  const env = { HOME: userHome, PATH: localBin, CANONSPEC_HOME: paths.home, SHELL: '/bin/zsh' };
  return { root, pkg, paths, localBin, env };
}

// The POSIX layout (symlinks into ~/.local/bin); Windows shims are covered in shortcuts-win.test.mjs.
test('mcp from the machine-wide install prints nothing on stdout and links nothing', { skip: process.platform === 'win32' ? 'POSIX command links' : false }, () => {
  const rt = fakeRuntime();
  try {
    const r = spawnSync(process.execPath, [join(rt.pkg, 'bin', 'canonspec.mjs'), 'mcp'], {
      env: rt.env,
      input: '',
      encoding: 'utf8',
      timeout: 20_000,
    });
    assert.equal(r.stdout, '');
    assert.deepEqual(readdirSync(rt.localBin), []);
    // The same copy, asked directly, would link: the check above is not empty.
    const probe = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', `const { linkCommands } = await import(${JSON.stringify(join(rt.pkg, 'lib', 'shortcuts.mjs'))});
const { homePaths } = await import(${JSON.stringify(join(rt.pkg, 'lib', 'paths.mjs'))});
console.log(JSON.stringify(linkCommands({ paths: homePaths(process.env.CANONSPEC_HOME) })));`],
      { env: rt.env, encoding: 'utf8' },
    );
    assert.equal(probe.status, 0, probe.stderr);
    assert.deepEqual(JSON.parse(probe.stdout).linked, ['canonspec', 'cspec']);
    assert.deepEqual(readdirSync(rt.localBin).sort(), ['canonspec', 'cspec']);
  } finally {
    rmSync(rt.root, { recursive: true, force: true });
  }
});

// ---- argument parsing ----------------------------------------------------------------------------

test('parseArgs takes a value flag as "--name value" or "--name=value"', () => {
  assert.deepEqual(parseArgs(['--out', 'dir']), { flags: { out: 'dir' }, args: [] });
  assert.deepEqual(parseArgs(['--out=dir']), { flags: { out: 'dir' }, args: [] });
  assert.deepEqual(parseArgs(['--out=a=b']), { flags: { out: 'a=b' }, args: [] });
  assert.deepEqual(parseArgs(['specs', '--ref', 'HEAD~1']), { flags: { ref: 'HEAD~1' }, args: ['specs'] });
  assert.deepEqual(parseArgs(['restore', '--database-url', 'postgres://x', 'f']), {
    flags: { 'database-url': 'postgres://x' },
    args: ['restore', 'f'],
  });
});

test('parseArgs keeps boolean flags and positional arguments', () => {
  assert.deepEqual(parseArgs(['file.tar.gz', '--force', '--json']), { flags: { force: true, json: true }, args: ['file.tar.gz'] });
});

test('parseArgs refuses a value flag without a value', () => {
  for (const argv of [['--out'], ['--out', '--force'], ['--out=']]) {
    assert.throws(() => parseArgs(argv), (err) => err instanceof UsageError && /--out needs a value/.test(err.message), argv.join(' '));
  }
});

test('backup and restore are in the usage text; restore without a file is a usage error', () => {
  const r = run('restore');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /backup \[--out <dir>\]/);
  assert.match(r.stderr, /restore <file> \[--force\]/);
  const missing = run('backup', '--out');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /^canonspec: --out needs a value\n/);
});

// ---- team mode (a home with team.json) -----------------------------------------------------------

function teamHome({ proxy = 'external' } = {}) {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-team-')));
  ensurePrivateDirs(paths);
  writeTeamConfig(paths, {
    version: 1,
    domain: 'spec.example.com',
    proxy,
    port: 3911,
    adminLogins: ['octocat'],
    githubClientId: 'client-id',
    githubClientSecret: 'client-secret-never-printed',
  });
  return paths;
}
const runIn = (paths, ...args) =>
  spawnSync(process.execPath, [bin, ...args], { env: { ...env, CANONSPEC_HOME: paths.home }, encoding: 'utf8', timeout: 30_000 });

const TEAM_REFUSAL =
  'canonspec: This machine runs a Canonspec team server (https://spec.example.com). ' +
  'Manage it with: sudo systemctl status|restart|stop canonspec-team\n';

test('local-only commands refuse on a team server', () => {
  const paths = teamHome();
  for (const argv of [['init'], ['start'], ['stop'], ['mcp'], ['ui'], ['project', 'list'], ['project', 'create', 'x'], ['__launcher']]) {
    const r = runIn(paths, ...argv);
    assert.equal(r.status, 1, argv.join(' '));
    assert.equal(r.stderr, TEAM_REFUSAL, argv.join(' '));
    assert.equal(r.stdout, '', argv.join(' '));
  }
  // Nothing was started: no launcher took the lock or wrote a server.json.
  assert.equal(existsSync(paths.lockFile), false);
  assert.equal(existsSync(paths.stateFile), false);
});

test('status on a team server reports the domain and the renderer', async () => {
  const paths = teamHome();
  assert.deepEqual(json(runIn(paths, 'status', '--json')), { running: false, mode: 'team', url: 'https://spec.example.com/' });
  const down = runIn(paths, 'status');
  assert.equal(down.status, 0, down.stderr);
  assert.equal(down.stdout, 'The team server is not running. Start it: sudo systemctl start canonspec-team\n');

  const child = spawn(process.execPath, [join(here, 'fixtures', 'fake-launcher.mjs')], {
    env: { PATH: process.env.PATH, CANONSPEC_HOME: paths.home, FAKE_VERSION: '0.9.0', FAKE_BOOT_MS: '0' },
    stdio: 'ignore',
  });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  try {
    for (let i = 0; i < 200 && !(await serverStatus(paths)).running; i++) await new Promise((r) => setTimeout(r, 50));
    writeFileSync(paths.rendererStatusFile, 'disabled\n');
    // spawnSync would block the fake launcher's answer to the health check: run the CLI async.
    const runAsync = (...args) =>
      new Promise((resolve) => {
        const c = spawn(process.execPath, [bin, ...args], { env: { ...env, CANONSPEC_HOME: paths.home } });
        let stdout = '';
        let stderr = '';
        c.stdout.on('data', (d) => (stdout += d));
        c.stderr.on('data', (d) => (stderr += d));
        c.once('exit', (status) => resolve({ status, stdout, stderr }));
      });
    const up = await runAsync('status', '--json');
    assert.equal(up.status, 0, up.stderr);
    assert.deepEqual(JSON.parse(up.stdout), {
      running: true, mode: 'team', url: 'https://spec.example.com/', version: '0.9.0', renderer: 'disabled',
    });
    const text = await runAsync('status');
    assert.equal(text.stdout, 'canonspec 0.9.0 serves https://spec.example.com (renderer: disabled)\n');
  } finally {
    child.kill('SIGTERM');
    await exited;
  }
});

test('logs on a team server points at the service log too', () => {
  const r = runIn(teamHome(), 'logs');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /==> server\.log <==\n\(no log yet\)\n==> renderer\.log <==\n\(no log yet\)\n/);
  assert.ok(r.stdout.endsWith('Service log: journalctl -u canonspec-team\n'), r.stdout);
  assert.doesNotMatch(runIn(homePaths(mkdtempSync(join(tmpdir(), 'ss-loc-'))), 'logs').stdout, /journalctl/);
});

test('__serve without team.json says how to set one up', () => {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-serve-')));
  const r = runIn(paths, '__serve');
  assert.equal(r.status, 1);
  assert.equal(r.stderr, `canonspec: No team.json in ${paths.home}: run "canonspec serve --domain <name>" first.\n`);
  assert.equal(existsSync(paths.lockFile), false);
});

test('serve refuses the client secret on the command line without printing it', () => {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-serve-')));
  for (const argv of [
    ['serve', '--domain', 'spec.example.com', '--github-client-secret=s3cr3t-value'],
    ['serve', '--domain', 'spec.example.com', '--github-client-secret', 's3cr3t-value'],
  ]) {
    const r = runIn(paths, ...argv);
    assert.equal(r.status, 1);
    assert.equal(
      r.stderr,
      'canonspec: Pass --github-client-secret-file <path>: the client secret is never accepted on the command line.\n',
    );
    assert.ok(!r.stdout.includes('s3cr3t') && !r.stderr.includes('s3cr3t'));
  }
  assert.equal(existsSync(paths.teamFile), false);
});

test('serve is not refused on a team server (it reconfigures one)', { skip: process.platform === 'linux' ? 'needs a machine without systemd' : false }, () => {
  const r = runIn(teamHome(), 'serve', '--domain', 'spec.example.com');
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'canonspec: canonspec serve runs on a Linux server with systemd.\n');
});

test('usage lists serve', () => {
  const r = run('frobnicate');
  assert.match(r.stderr, /serve --domain <name>/);
  assert.match(r.stderr, /--behind-proxy \| --caddy/);
  assert.match(r.stderr, /--database-url-file <path>/);
  assert.deepEqual(parseArgs(['serve', '--database-url-file', '/x', '--caddy']), {
    flags: { 'database-url-file': '/x', caddy: true },
    args: ['serve'],
  });
});

test('backup on a team server whose service is stopped says how to start it', () => {
  const paths = teamHome();
  const r = runIn(paths, 'backup', '--out', paths.home);
  assert.equal(r.status, 1);
  assert.equal(r.stderr, 'canonspec: The team server is not running. Start it: sudo systemctl start canonspec-team\n');
  // It never starts a local server in its place.
  assert.equal(existsSync(paths.stateFile), false);
});

test('restore on a team server while the server holds the lock says how to stop it', () => {
  const paths = teamHome();
  const archive = join(paths.home, 'backup.tar.gz');
  writeFileSync(archive, 'not read');
  const lock = acquireLock(paths);
  assert.ok(lock);
  try {
    const r = runIn(paths, 'restore', archive);
    assert.equal(r.status, 1);
    assert.equal(r.stderr, 'canonspec: Stop the server first: sudo systemctl stop canonspec-team\n');
  } finally {
    lock.release();
  }
});

test('openBrowser uses explorer on Windows, hidden and detached', () => {
  const calls = [];
  const spawner = (command, args, options) => {
    calls.push({ command, args, options });
    return { on() { return this; }, unref() {} };
  };
  openBrowser('C:\\Users\\me\\.canonspec\\open-ui.html', spawner, 'win32');
  assert.deepEqual(calls, [
    {
      command: 'explorer.exe',
      args: ['C:\\Users\\me\\.canonspec\\open-ui.html'],
      options: { detached: true, stdio: 'ignore', windowsHide: true },
    },
  ]);
});
