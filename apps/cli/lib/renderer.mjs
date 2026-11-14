import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const CHILD = join(dirname(fileURLToPath(import.meta.url)), 'renderer-child.mjs');
const STOP_GRACE_MS = 5_000;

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
      { env: { ...env, PLAYWRIGHT_BROWSERS_PATH: paths.browsers }, stdio: ['ignore', log, log] },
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

function writeStatus(paths, value) {
  mkdirSync(dirname(paths.rendererStatusFile), { recursive: true, mode: 0o700 });
  writeFileSync(paths.rendererStatusFile, `${value}\n`);
}

/** Makes sure the headless shell is present. Status file: downloading, then
 * ready or failed. A failed status is retried by the next call. */
export async function ensureChromium(paths, { install = defaultInstall, env = process.env } = {}) {
  if (env.SCREEN_SPEC_SKIP_BROWSER === '1') {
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
    try {
      mkdirSync(paths.logs, { recursive: true, mode: 0o700 });
      writeFileSync(join(paths.logs, 'renderer.log'), `chromium install failed: ${err?.message ?? err}\n`, { flag: 'a' });
    } catch {}
    writeStatus(paths, 'failed');
    return 'failed';
  }
}

/** Spawns the renderer on 127.0.0.1:<port> with `env` (plus PLAYWRIGHT_BROWSERS_PATH); resolves
 * once it is listening. */
export async function startRenderer(paths, rendererDir, { port, env = process.env }) {
  const log = appendLog(paths);
  const child = spawn(process.execPath, [CHILD, rendererDir, String(port)], {
    env: { ...env, PLAYWRIGHT_BROWSERS_PATH: paths.browsers },
    stdio: ['ignore', log, log, 'ipc'],
  });
  closeSync(log);
  const exited = new Promise((resolve) => child.once('exit', resolve));
  await new Promise((resolve, reject) => {
    child.once('message', (m) => (m?.listening ? resolve() : reject(new Error('renderer child sent no port'))));
    child.once('error', reject);
    exited.then((code) => reject(new Error(`renderer exited before listening (code ${code}); see logs/renderer.log`)));
  });
  return {
    wsUrl: `ws://127.0.0.1:${port}`,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
      await exited;
      clearTimeout(timer);
    },
  };
}
