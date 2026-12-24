import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readlinkSync, realpathSync, lstatSync, symlinkSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { captureLinks, relinkExternals, installedPackageDir } from '../lib/externals.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));

function pkg(dir, name) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name }));
  return dir;
}

// A trimmed copy of what `next build` with output standalone emits under pnpm.
function fakeStandalone() {
  const app = tmp('ss-app-');
  pkg(join(app, 'node_modules/.pnpm/next@16/node_modules/next'), 'next');
  pkg(join(app, 'node_modules/.pnpm/react@19/node_modules/react'), 'react');
  pkg(join(app, 'node_modules/.pnpm/pg@8/node_modules/pg'), 'pg');
  mkdirSync(join(app, 'apps/web/node_modules'), { recursive: true });
  mkdirSync(join(app, 'apps/web/.next/node_modules'), { recursive: true });
  symlinkSync('../../../node_modules/.pnpm/next@16/node_modules/next', join(app, 'apps/web/node_modules/next'));
  symlinkSync('../../react@19/node_modules/react', join(app, 'node_modules/.pnpm/next@16/node_modules/react'));
  symlinkSync('../../../../node_modules/.pnpm/pg@8/node_modules/pg', join(app, 'apps/web/.next/node_modules/pg-71df'));
  // Native packages whose traced copies the build removed: the links now dangle.
  symlinkSync('../../../../node_modules/.pnpm/sharp@0.35/node_modules/sharp', join(app, 'apps/web/.next/node_modules/sharp-5843'));
  symlinkSync(
    '../../../../node_modules/.pnpm/playwright-core@1.62/node_modules/playwright-core',
    join(app, 'apps/web/.next/node_modules/playwright-core-fee0'),
  );
  mkdirSync(join(app, 'node_modules/.pnpm/node_modules/@img'), { recursive: true });
  symlinkSync('../../@img+sharp-darwin-arm64@0.35/node_modules/@img/sharp-darwin-arm64', join(app, 'node_modules/.pnpm/node_modules/@img/sharp-darwin-arm64'));
  return app;
}

function installed() {
  const root = tmp('ss-installed-');
  return {
    sharp: pkg(join(root, 'node_modules/sharp'), 'sharp'),
    'playwright-core': pkg(join(root, 'node_modules/playwright-core'), 'playwright-core'),
  };
}

test('captureLinks records every link, removes them, and drops links to removed platform packages', () => {
  const app = fakeStandalone();
  const manifest = captureLinks(app, ['sharp', 'playwright-core']);
  assert.deepEqual(manifest, {
    links: [
      { path: 'apps/web/.next/node_modules/pg-71df', target: '../../../../node_modules/.pnpm/pg@8/node_modules/pg' },
      { path: 'apps/web/node_modules/next', target: '../../../node_modules/.pnpm/next@16/node_modules/next' },
      { path: 'node_modules/.pnpm/next@16/node_modules/react', target: '../../react@19/node_modules/react' },
    ],
    externals: [
      { path: 'apps/web/.next/node_modules/playwright-core-fee0', package: 'playwright-core' },
      { path: 'apps/web/.next/node_modules/sharp-5843', package: 'sharp' },
    ],
    dropped: ['node_modules/.pnpm/node_modules/@img/sharp-darwin-arm64'],
  });
  assert.equal(existsSync(join(app, 'apps/web/node_modules/next/package.json')), false);
  assert.throws(() => lstatSync(join(app, 'apps/web/.next/node_modules/sharp-5843')), { code: 'ENOENT' });
  assert.throws(() => lstatSync(join(app, 'node_modules/.pnpm/node_modules/@img/sharp-darwin-arm64')), { code: 'ENOENT' });
});

test('captureLinks refuses a link that leaves the app directory', () => {
  const app = tmp('ss-app-');
  symlinkSync('/usr', join(app, 'escape'));
  assert.throws(() => captureLinks(app, []), /escape/);
});

test('relinkExternals restores the app links and points externals at the installed packages', () => {
  const app = fakeStandalone();
  writeFileSync(join(app, 'externals.json'), JSON.stringify(captureLinks(app, ['sharp', 'playwright-core'])));
  const dirs = installed();

  relinkExternals(app, (name) => dirs[name]);

  // The recorded relative target; on Windows a junction, whose target is absolute.
  const next = 'node_modules/.pnpm/next@16/node_modules/next';
  assert.equal(readlinkSync(join(app, 'apps/web/node_modules/next')), process.platform === 'win32' ? join(app, next) : `../../../${next}`);
  assert.equal(JSON.parse(readFileSync(join(app, 'apps/web/node_modules/next/package.json'), 'utf8')).name, 'next');
  assert.equal(JSON.parse(readFileSync(join(app, 'apps/web/.next/node_modules/pg-71df/package.json'), 'utf8')).name, 'pg');
  assert.equal(readlinkSync(join(app, 'apps/web/.next/node_modules/sharp-5843')), dirs.sharp);
  assert.equal(readlinkSync(join(app, 'apps/web/.next/node_modules/playwright-core-fee0')), dirs['playwright-core']);
  assert.equal(existsSync(join(app, 'node_modules/.pnpm/node_modules/@img/sharp-darwin-arm64')), false);
});

test('relinkExternals twice is a no-op', () => {
  const app = fakeStandalone();
  writeFileSync(join(app, 'externals.json'), JSON.stringify(captureLinks(app, ['sharp', 'playwright-core'])));
  const dirs = installed();
  relinkExternals(app, (name) => dirs[name]);
  const before = lstatSync(join(app, 'apps/web/.next/node_modules/sharp-5843'), { bigint: true });

  relinkExternals(app, (name) => dirs[name]);

  const after = lstatSync(join(app, 'apps/web/.next/node_modules/sharp-5843'), { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.birthtimeNs, before.birthtimeNs);
  assert.equal(readlinkSync(join(app, 'apps/web/.next/node_modules/sharp-5843')), dirs.sharp);
});

test('relinkExternals re-points a link left by an earlier install', () => {
  const app = fakeStandalone();
  writeFileSync(join(app, 'externals.json'), JSON.stringify(captureLinks(app, ['sharp', 'playwright-core'])));
  const old = installed();
  relinkExternals(app, (name) => old[name]);
  rmSync(old.sharp, { recursive: true });
  const current = installed();

  relinkExternals(app, (name) => current[name]);

  assert.equal(readlinkSync(join(app, 'apps/web/.next/node_modules/sharp-5843')), current.sharp);
});

test('windows relinks with absolute junction targets', () => {
  const app = fakeStandalone();
  writeFileSync(join(app, 'externals.json'), JSON.stringify(captureLinks(app, ['sharp', 'playwright-core'])));
  const dirs = installed();
  const opts = { platform: 'win32' };
  relinkExternals(app, (name) => dirs[name], opts);

  const expected = {
    'apps/web/node_modules/next': 'node_modules/.pnpm/next@16/node_modules/next',
    'apps/web/.next/node_modules/pg-71df': 'node_modules/.pnpm/pg@8/node_modules/pg',
    'node_modules/.pnpm/next@16/node_modules/react': 'node_modules/.pnpm/react@19/node_modules/react',
  };
  for (const [link, real] of Object.entries(expected)) {
    const target = readlinkSync(join(app, link));
    assert.ok(isAbsolute(target), `${link} -> ${target} is not absolute`);
    assert.equal(realpathSync(join(app, link)), realpathSync(join(app, real)));
  }
  assert.equal(readlinkSync(join(app, 'apps/web/.next/node_modules/sharp-5843')), dirs.sharp);

  const before = lstatSync(join(app, 'apps/web/node_modules/next'), { bigint: true });
  relinkExternals(app, (name) => dirs[name], opts);
  const after = lstatSync(join(app, 'apps/web/node_modules/next'), { bigint: true });
  assert.equal(after.ino, before.ino);
  assert.equal(after.birthtimeNs, before.birthtimeNs);
});

test('installedPackageDir finds the packages installed beside the CLI', () => {
  // sharp does not export ./package.json, so a plain require.resolve('sharp/package.json') throws.
  for (const name of ['sharp', 'playwright-core']) {
    const dir = installedPackageDir(name);
    assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name, name);
  }
});
