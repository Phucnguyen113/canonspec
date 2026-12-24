import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { browserInputs, collectNotices, fontNotices, formatNotices } from '../scripts/third-party-notices.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'ss-notices-'));

function file(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function pkg(root, pnpmDir, name, fields, files = {}) {
  const dir = join(root, 'node_modules/.pnpm', pnpmDir, 'node_modules', name);
  file(join(dir, 'package.json'), JSON.stringify({ name, ...fields }));
  for (const [rel, content] of Object.entries(files)) file(join(dir, rel), content);
  return dir;
}

test('lists each traced package once, with its licence text from the copy or the source tree', () => {
  const app = tmp();
  const source = tmp();
  // Traced into the standalone: package.json, no licence file.
  pkg(app, 'react@19.2.4', 'react', { version: '19.2.4', license: 'MIT' });
  pkg(source, 'react@19.2.4', 'react', { version: '19.2.4', license: 'MIT' }, { LICENSE: 'MIT react text' });
  // Scoped, with its licence traced along.
  pkg(app, '@swc+helpers@0.5.15', '@swc/helpers', { version: '0.5.15', license: 'Apache-2.0' }, { 'LICENSE.md': 'Apache text' });
  // A dependency link inside a pnpm dir is not a package of its own.
  symlinkSync('../../react@19.2.4/node_modules/react', join(app, 'node_modules/.pnpm/@swc+helpers@0.5.15/node_modules/react'));
  // No licence text anywhere.
  pkg(app, 'xtend@4.0.2', 'xtend', { version: '4.0.2', license: 'MIT' });
  // Bundled into realtime.mjs (esbuild metafile input paths, relative to the source root).
  pkg(source, 'ws@8.22.2', 'ws', { version: '8.22.2', license: 'MIT' }, { LICENSE: 'ws text' });

  const notices = collectNotices({
    appDir: app,
    sourceRoot: source,
    bundledInputs: ['node_modules/.pnpm/ws@8.22.2/node_modules/ws/lib/websocket.js', 'apps/web/realtime/server.ts'],
  });
  assert.deepEqual(
    notices.map((n) => [n.name, n.version, n.license, n.text]),
    [
      ['@swc/helpers', '0.5.15', 'Apache-2.0', 'Apache text'],
      ['react', '19.2.4', 'MIT', 'MIT react text'],
      ['ws', '8.22.2', 'MIT', 'ws text'],
      ['xtend', '4.0.2', 'MIT', null],
    ],
  );
  const text = formatNotices(notices);
  assert.match(text, /^Third-party software in the canonspec package/);
  assert.match(text, /\nreact 19\.2\.4\nSource: https:\/\/www\.npmjs\.com\/package\/react\/v\/19\.2\.4\nLicense: MIT\n\nMIT react text\n/);
  assert.match(text, /\nxtend 4\.0\.2\nSource: \S+\nLicense: MIT\n\n\(no licence text in the package\)\n/);
});

test('lists the packages and fonts of the browser bundles from their source maps', () => {
  const source = tmp();
  pkg(source, 'mermaid@12.4.1', 'mermaid', { version: '12.4.1', license: 'MIT' }, { LICENSE: 'mermaid text', THIRD_PARTY_NOTICES: 'pele text' });
  pkg(source, '@formatjs+parser@3.5.13_peer@1.0.0', '@formatjs/parser', { version: '3.5.13', license: 'MIT' }, { LICENSE: 'formatjs text' });
  const dir = tmp();
  const root = 'turbopack:///[project]/node_modules/.pnpm';
  file(join(dir, 'chunks/a.js.map'), JSON.stringify({ sources: [`${root}/mermaid%4012.4.1/node_modules/mermaid/dist/a.mjs`, null] }));
  // A package's own source map can drop its folder name from the path.
  file(join(dir, 'chunks/b.js.map'), JSON.stringify({ sections: [{ map: { sources: [`${root}/@formatjs+parser@3.5.13_peer@1.0.0/node_modules/@formatjs/x.ts`, 'turbopack:///[next]/internal/font/google/archivo_14c4dac1.module.css'] } }] }));

  const inputs = browserInputs(dir);
  assert.deepEqual(
    collectNotices({ appDir: tmp(), sourceRoot: source, bundledInputs: inputs }).map((n) => [n.name, n.text]),
    [['@formatjs/parser', 'formatjs text'], ['mermaid', 'mermaid text\n\npele text']],
  );
  const fonts = fontNotices(inputs);
  assert.match(formatNotices(fonts), /\narchivo \(font\)\nLicense: OFL-1\.1\n\nCopyright/);
  assert.throws(() => fontNotices(inputs, tmp()), /add the licence of this font/);
  assert.throws(() => browserInputs(tmp()), /no source maps/);
});
