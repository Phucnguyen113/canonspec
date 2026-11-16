import { spawn } from 'node:child_process';
import { stopProcess } from './child.mjs';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const CHILD = join(dirname(fileURLToPath(import.meta.url)), 'renderer-child.mjs');
const PROBE = join(dirname(fileURLToPath(import.meta.url)), 'chromium-probe.mjs');
const STOP_GRACE_MS = 5_000;
const PROBE_TIMEOUT_MS = 60_000;
const INSTALL_DEPS_HINT =
  'Chromium could not start on this machine, so HTML design tools are off. If the lines above ' +
  'name missing libraries (common on a bare Linux), install them with: sudo npx playwright install-deps chromium';

function playwrightDir() {
  return dirname(require.resolve('playwright-core/package.json'));
}

/** Directory playwright-core 1.62.1 installs chromium-headless-shell into.
 * The revision comes from playwright-core's own browsers.json, so it follows
 * the pinned dependency; the INSTALLATION_COMPLETE marker inside it is what
 * `playwright install` writes last. */
export function headlessShellDir(browsersPath) {
  const { browsers } = JSON.parse(readFileSync(join(playwrightDir(), 'browsers.json'), 'utf8'));
  const { revision } = browsers.find((b) => b.name === 'chromium-headless-shell');
  return join(browsersPath, `chromium_headless_shell-${revision}`);
}

function isInstalled(browsersPath) {
  return existsSync(join(headlessShellDir(browsersPath), 'INSTALLATION_COMPLETE'));
}

function appendLog(paths) {
  mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
  return openSync(join(paths.logs, 'renderer.log'), 'a');
}

export function defaultInstall(paths, env = process.env) {
  mkdirSync(paths.browsers, { recursive: true, mode: 0o700 });
  const log = appendLog(paths);
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(playwrightDir(), 'cli.js'), 'install', 'chromium-headless-shell'],
      { env: { ...env, PLAYWRIGHT_BROWSERS_PATH: paths.browsers }, stdio: ['ignore', log, log], windowsHide: true },
    );
    child.once('error', (err) => {
      closeSync(log);
      reject(err);
    });
    child.once('exit', (code, signal) => {
      closeSync(log);
      if (code === 0) resolve();
      else reject(new Error(`playwright install exited with ${code ?? signal}`));
    });
  });
}

function logLine(paths, line) {
  try {
    mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
    writeFileSync(join(paths.logs, 'renderer.log'), `${line}\n`, { flag: 'a' });
  } catch {}
}

function writeStatus(paths, value) {
  mkdirSync(dirname(paths.rendererStatusFile), { recursive: true, mode: 0o700 });
  writeFileSync(paths.rendererStatusFile, `${value}\n`);
}

/** Makes sure the headless shell is present. Status file: downloading, then
 * ready or failed. A failed status is retried by the next call. */
export async function ensureChromium(paths, { install = defaultInstall, env = process.env } = {}) {
  if (env.CANONSPEC_SKIP_BROWSER === '1') {
    writeStatus(paths, 'failed');
    return 'failed';
  }
  if (isInstalled(paths.browsers)) {
    writeStatus(paths, 'ready');
    return 'ready';
  }
  writeStatus(paths, 'downloading');
  try {
    await install(paths, env);
    writeStatus(paths, 'ready');
    return 'ready';
  } catch (err) {
    logLine(paths, `chromium install failed: ${err?.message ?? err}`);
    writeStatus(paths, 'failed');
    return 'failed';
  }
}

/** Starts and closes Chromium once in a child process, the way the renderer will. A download that
 * completed can still fail to start (missing system libraries on Linux): then the status becomes
 * failed and renderer.log gets Playwright's error and the install-deps hint. Returns whether it
 * started. */
export async function probeChromium(paths, rendererDir, { env = process.env } = {}) {
  const log = appendLog(paths);
  let started;
  try {
    started = new Promise((resolve) => {
      const child = spawn(process.execPath, [PROBE, rendererDir], {
        env: { ...env, PLAYWRIGHT_BROWSERS_PATH: paths.browsers },
        stdio: ['ignore', log, log],
        windowsHide: true,
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), PROBE_TIMEOUT_MS);
      child.once('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
      });
    });
  } finally {
    closeSync(log);
  }
  if (await started) return true;
  logLine(paths, INSTALL_DEPS_HINT);
  writeStatus(paths, 'failed');
  return false;
}

/** Spawns the renderer on 127.0.0.1:<port> with `env` (plus PLAYWRIGHT_BROWSERS_PATH); resolves
 * once it is listening. `exited` resolves with { code, signal, expected } when the child is gone;
 * one that goes away without stop() (a crash) marks the status failed and says so in
 * renderer.log, and the rest of the server keeps running. */
export async function startRenderer(paths, rendererDir, { port, env = process.env }) {
  const log = appendLog(paths);
  const child = spawn(process.execPath, [CHILD, rendererDir, String(port)], {
    env: { ...env, PLAYWRIGHT_BROWSERS_PATH: paths.browsers },
    stdio: ['ignore', log, log, 'ipc'],
    windowsHide: true,
  });
  closeSync(log);
  let stopping = false;
  const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  await new Promise((resolve, reject) => {
    child.once('message', (m) => (m?.listening ? resolve() : reject(new Error('renderer child sent no port'))));
    child.once('error', reject);
    exit.then(({ code, signal }) => reject(new Error(`renderer exited before listening (${signal ?? `code ${code}`}); see logs/renderer.log`)));
  });
  const exited = exit.then(({ code, signal }) => {
    if (!stopping) {
      logLine(paths, `renderer exited unexpectedly (${signal ?? `code ${code}`}); HTML design tools are off until the next start`);
      writeStatus(paths, 'failed');
    }
    return { code, signal, expected: stopping };
  });
  return {
    wsUrl: `ws://127.0.0.1:${port}`,
    pid: child.pid,
    exited,
    async stop() {
      stopping = true;
      if (child.exitCode !== null || child.signalCode !== null) return;
      await stopProcess(child, exit, { graceMs: STOP_GRACE_MS });
    },
  };
}
