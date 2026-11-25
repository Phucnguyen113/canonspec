import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const kitRoot = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, kitRoot), 'utf8');

test('LICENSE is Canonspec\'s MIT license, the same as the monorepo\'s', () => {
  const license = read('LICENSE');
  assert.match(license, /^MIT License\n/);
  assert.doesNotMatch(license, /Jesse Vincent/);
  assert.equal(license, readFileSync(new URL('../../LICENSE', kitRoot), 'utf8'));
});

// The hooks and run-hook.cmd are adapted from superpowers, so its license ships with the kit.
test('LICENSE.superpowers keeps Jesse Vincent copyright', () => {
  assert.match(read('LICENSE.superpowers'), /Copyright \(c\) 2025 Jesse Vincent/);
});

test('package.json is the private workspace package', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, '@canonspec/canonspec-kit');
  assert.equal(pkg.private, true);
  assert.equal(pkg.version, '0.1.0');
  assert.equal('main' in pkg, false);
  assert.equal('pi' in pkg, false);
});

test('kit.config.json declares name, the tested superpowers (for canonspec-dev only) and the addendum flag', () => {
  const cfg = JSON.parse(read('canonspec/kit.config.json'));
  assert.deepEqual(cfg, {
    name: 'canonspec-kit',
    displayName: 'Canonspec Kit',
    distRepo: 'https://github.com/Phucnguyen113/canonspec-kit',
    superpowers: { repo: 'https://github.com/obra/superpowers', testedTag: 'v7.0.2', testedCommit: '22f0b463e7a5e579904dd6211a520321035526f7' },
    superpowersFor: ['canonspec-dev'],
    addendum: { reminder: false },
    cliVersion: '0.2.0',
  });
});
