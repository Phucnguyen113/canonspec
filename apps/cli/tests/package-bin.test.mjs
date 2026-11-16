import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('cspec is a short name for the same command as canonspec', () => {
  assert.equal(pkg.name, 'canonspec');
  assert.equal(pkg.bin.canonspec, 'bin/canonspec.mjs');
  assert.equal(pkg.bin.cspec, pkg.bin.canonspec);
});

test('the package points at the canonspec repository', () => {
  assert.equal(pkg.repository.url, 'git+https://github.com/Phucnguyen113/canonspec.git');
});
