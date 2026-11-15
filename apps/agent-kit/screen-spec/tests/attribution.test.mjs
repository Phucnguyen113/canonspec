import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const kitRoot = new URL('../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, kitRoot), 'utf8');

test('upstream LICENSE keeps Jesse Vincent copyright', () => {
  assert.match(read('LICENSE'), /Copyright \(c\) 2025 Jesse Vincent/);
});

test('package.json is the private workspace package', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, '@screen-spec/agent-kit');
  assert.equal(pkg.private, true);
});

test('kit.config.json declares name and upstream', () => {
  const cfg = JSON.parse(read('screen-spec/kit.config.json'));
  assert.deepEqual(cfg, {
    name: 'screen-spec-agent',
    displayName: 'Screen-spec Agent',
    distRepo: 'https://github.com/Phucnguyen113/screen-spec-agent',
    upstream: { repo: 'https://github.com/obra/superpowers', tag: 'v7.0.2' },
    cliVersion: '0.2.0',
  });
});
