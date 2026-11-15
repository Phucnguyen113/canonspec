import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-renderer-version.mjs');

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

// A repo root with the four places that pin Playwright.
function fixture({ renderer = '1.62.1', image = '1.62.1', cli = '1.62.1', web = '1.62.1', dockerfile } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ss-renderer-version-'));
  write(join(root, 'apps/renderer/package.json'), JSON.stringify({ dependencies: { 'playwright-core': renderer, ws: '8.22.2' } }));
  write(
    join(root, 'apps/renderer/Dockerfile'),
    dockerfile ?? `# Must match playwright-core exactly.\nFROM mcr.microsoft.com/playwright:v${image}-noble\nWORKDIR /app\n`,
  );
  write(join(root, 'apps/cli/package.json'), JSON.stringify({ name: 'screen-spec', version: '0.1.0', dependencies: { 'playwright-core': cli } }));
  write(
    join(root, 'apps/web/package.json'),
    JSON.stringify({ name: 'web', dependencies: { 'playwright-core': web }, devDependencies: { '@playwright/test': '^1.62.1' } }),
  );
  return root;
}

const check = (root) => spawnSync(process.execPath, [script, root], { encoding: 'utf8' });

test('passes when the renderer, its image and the CLI pin the same Playwright', () => {
  const r = check(fixture());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /1\.62\.1/);
});

for (const [name, versions, wrong] of [
  ['the renderer package', { renderer: '1.62.0' }, '1.62.0'],
  ['the Dockerfile image', { image: '1.61.1' }, '1.61.1'],
  ['the CLI package', { cli: '1.63.0' }, '1.63.0'],
  ['the web app package', { web: '1.61.0' }, '1.61.0'],
]) {
  test(`fails with a message naming every version when ${name} differs`, () => {
    const r = check(fixture(versions));
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(wrong.replaceAll('.', '\\.')));
    assert.match(r.stderr, /apps\/renderer\/package\.json/);
    assert.match(r.stderr, /apps\/renderer\/Dockerfile/);
    assert.match(r.stderr, /apps\/cli\/package\.json/);
    assert.match(r.stderr, /apps\/web\/package\.json/);
  });
}

test('fails on a range rather than an exact version', () => {
  const r = check(fixture({ renderer: '^1.62.1', cli: '^1.62.1' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /exact/);
});

test('fails when the Dockerfile has no Playwright base image', () => {
  const r = check(fixture({ dockerfile: 'FROM node:22-bookworm\n' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /mcr\.microsoft\.com\/playwright/);
});

test('fails when a package has no playwright-core', () => {
  const root = fixture();
  write(join(root, 'apps/cli/package.json'), JSON.stringify({ name: 'screen-spec', dependencies: {} }));
  const r = check(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /apps\/cli\/package\.json/);
});

test('fails on a range in the web app package', () => {
  const r = check(fixture({ web: '^1.62.1' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /exact/);
  assert.match(r.stderr, /apps\/web\/package\.json \(playwright-core\): \^1\.62\.1/);
});

test('the repository itself pins one Playwright everywhere', () => {
  const r = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /web app/);
});
