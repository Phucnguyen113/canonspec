import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('sspec is a short name for the same command as screen-spec', () => {
  assert.equal(pkg.bin['screen-spec'], 'bin/screen-spec.mjs');
  assert.equal(pkg.bin.sspec, pkg.bin['screen-spec']);
});
