#!/usr/bin/env node
// Release check: Playwright's client and server refuse mismatched versions, so the renderer image
// (its base image and its playwright-core), the CLI's playwright-core and the web app's (the
// client that connects to the renderer) must pin one exact version. Exits 1 with a message naming
// each place otherwise.
// Usage: node scripts/check-renderer-version.mjs [repo root]   (default: this repo)
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..'));
const EXACT = /^\d+\.\d+\.\d+$/;
const IMAGE = /^\s*FROM\s+mcr\.microsoft\.com\/playwright:v(\S+?)(?:-[a-z]\S*)?\s*$/im;

function packagePin(rel) {
  const pkg = JSON.parse(readFileSync(join(root, rel), 'utf8'));
  return pkg.dependencies?.['playwright-core'] ?? pkg.devDependencies?.['playwright-core'] ?? null;
}

function imagePin(rel) {
  return IMAGE.exec(readFileSync(join(root, rel), 'utf8'))?.[1] ?? null;
}

const pins = [
  ['apps/renderer/package.json', 'playwright-core', packagePin('apps/renderer/package.json')],
  ['apps/renderer/Dockerfile', 'FROM mcr.microsoft.com/playwright:v<x>', imagePin('apps/renderer/Dockerfile')],
  ['apps/cli/package.json', 'playwright-core', packagePin('apps/cli/package.json')],
  ['apps/web/package.json', 'playwright-core', packagePin('apps/web/package.json')],
];

const listing = pins.map(([file, what, version]) => `  ${file} (${what}): ${version ?? 'not found'}`).join('\n');
const fail = (why) => {
  console.error(`${why}\n${listing}`);
  process.exit(1);
};

if (pins.some(([, , v]) => v === null)) fail('Playwright is not pinned everywhere the renderer needs it:');
if (pins.some(([, , v]) => !EXACT.test(v))) fail('Playwright must be pinned to an exact version (x.y.z, no range) in:');
if (new Set(pins.map(([, , v]) => v)).size !== 1) {
  fail("Playwright versions differ; the renderer image's client and server would refuse each other:");
}
console.log(`Playwright ${pins[0][2]} everywhere (renderer package, renderer image, CLI, web app).`);
