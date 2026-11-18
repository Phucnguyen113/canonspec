import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { homePaths } from '../lib/paths.mjs';
import { ensureChromium, probeChromium, startRenderer, headlessShellDir } from '../lib/renderer.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const rendererDir = join(here, '..', '..', 'renderer');
const tmpPaths = () => {
  const paths = homePaths(mkdtempSync(join(tmpdir(), 'ss-rd-')));
  mkdirSync(paths.home, { recursive: true });
  return paths;
};
const status = (paths) => readFileSync(paths.rendererStatusFile, 'utf8').trim();

test('status goes downloading -> ready', async () => {
  const paths = tmpPaths();
  const seen = [];
  const install = async () => {
    seen.push(status(paths));
  };
  assert.equal(await ensureChromium(paths, { install, env: {} }), 'ready');
  assert.deepEqual(seen, ['downloading']);
  assert.equal(status(paths), 'ready');
});

test('marks the renderer failed and retries on next start', async () => {
  const paths = tmpPaths();
  const rejecting = async () => {
    throw new Error('offline');
  };
  assert.equal(await ensureChromium(paths, { install: rejecting, env: {} }), 'failed');
  assert.equal(status(paths), 'failed');
  assert.equal(await ensureChromium(paths, { install: async () => {}, env: {} }), 'ready');
  assert.equal(status(paths), 'ready');
});

test('an already installed browser is ready without installing', async () => {
  const paths = tmpPaths();
  const dir = headlessShellDir(paths.browsers);
  mkdirSync(dir, { recursive: true });
  await import('node:fs').then((fs) => fs.writeFileSync(join(dir, 'INSTALLATION_COMPLETE'), ''));
  let installed = false;
  const install = async () => {
    installed = true;
  };
  assert.equal(await ensureChromium(paths, { install, env: {} }), 'ready');
  assert.equal(installed, false);
  assert.equal(status(paths), 'ready');
});

test('CANONSPEC_SKIP_BROWSER writes failed and installs nothing', async () => {
  const paths = tmpPaths();
  let installed = false;
  const install = async () => {
    installed = true;
  };
  const env = { CANONSPEC_SKIP_BROWSER: '1' };
  assert.equal(await ensureChromium(paths, { install, env }), 'failed');
  assert.equal(installed, false);
  assert.equal(status(paths), 'failed');
});

test('renderer child listens on loopback only', async (t) => {
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  const paths = tmpPaths();
  // The child only needs a browser path at connect time; listening does not launch one.
  paths.browsers = existsSync(cache) ? cache : paths.browsers;
  const port = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
  const renderer = await startRenderer(paths, rendererDir, { port });
  try {
    assert.equal(renderer.wsUrl, `ws://127.0.0.1:${port}`);
    await new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1', resolve);
      sock.on('error', reject);
      sock.on('connect', () => sock.destroy());
    });
    const external = Object.values((await import('node:os')).networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal);
    if (external) {
      await assert.rejects(
        new Promise((resolve, reject) => {
          const sock = net.connect(port, external.address, resolve);
          sock.on('error', reject);
        }),
      );
    } else t.diagnostic('no external interface to probe');
  } finally {
    await renderer.stop();
  }
});

const rendererLog = (paths) => (existsSync(join(paths.logs, 'renderer.log')) ? readFileSync(join(paths.logs, 'renderer.log'), 'utf8') : '');
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// Chromium that will not start (here: not there at all; on a bare Linux box: missing system
// libraries) must not leave the status at ready.
test('probeChromium marks the renderer failed and logs the install-deps hint when Chromium cannot start', async () => {
  const paths = tmpPaths();
  writeFileSync(paths.rendererStatusFile, 'ready\n');
  assert.equal(await probeChromium(paths, rendererDir, { env: { PATH: process.env.PATH } }), false);
  assert.equal(status(paths), 'failed');
  const log = rendererLog(paths);
  assert.match(log, /Executable doesn't exist/); // Playwright's own explanation
  assert.match(log, /sudo npx playwright install-deps chromium/);
});

// The headless shell a developer machine already has for this playwright-core, if any.
const cachedBrowsers = [join(homedir(), 'Library', 'Caches', 'ms-playwright'), join(homedir(), '.cache', 'ms-playwright')]
  .find((dir) => existsSync(join(headlessShellDir(dir), 'INSTALLATION_COMPLETE')));

test('probeChromium passes when Chromium starts', { skip: cachedBrowsers ? false : 'no chromium-headless-shell for this playwright-core in the Playwright cache' }, async () => {
  const paths = tmpPaths();
  paths.browsers = cachedBrowsers;
  writeFileSync(paths.rendererStatusFile, 'ready\n');
  assert.equal(await probeChromium(paths, rendererDir, { env: { PATH: process.env.PATH } }), true);
  assert.equal(status(paths), 'ready');
});

test('a renderer that exits on its own is marked failed and logged; one that is stopped is not', async () => {
  const paths = tmpPaths();
  writeFileSync(paths.rendererStatusFile, 'ready\n');
  const crashing = await startRenderer(paths, rendererDir, { port: await freePort() });
  process.kill(crashing.pid, 'SIGKILL');
  // Windows has no signals: a process killed from outside exits with code 1.
  const killed = process.platform === 'win32' ? { code: 1, signal: null } : { code: null, signal: 'SIGKILL' };
  assert.deepEqual(await crashing.exited, { ...killed, expected: false });
  assert.equal(status(paths), 'failed');
  assert.match(rendererLog(paths), process.platform === 'win32' ? /renderer exited unexpectedly \(code 1\)/ : /renderer exited unexpectedly \(SIGKILL\)/);

  writeFileSync(paths.rendererStatusFile, 'ready\n');
  const stopped = await startRenderer(paths, rendererDir, { port: await freePort() });
  await stopped.stop();
  assert.equal((await stopped.exited).expected, true);
  assert.equal(status(paths), 'ready');
});
