import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { homePaths } from '../lib/paths.mjs';
import { ensureChromium, startRenderer, headlessShellDir } from '../lib/renderer.mjs';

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

test('SCREEN_SPEC_SKIP_BROWSER writes failed and installs nothing', async () => {
  const paths = tmpPaths();
  let installed = false;
  const install = async () => {
    installed = true;
  };
  const env = { SCREEN_SPEC_SKIP_BROWSER: '1' };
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
