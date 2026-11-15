import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOCAL_USER_ID } from '../lib/local-user.mjs';

test('LOCAL_USER_ID matches the web app', () => {
  const source = readFileSync(new URL('../../web/src/lib/local-mode-core.ts', import.meta.url), 'utf8');
  const match = source.match(/LOCAL_USER_ID = '([^']+)'/);
  assert.ok(match, 'apps/web/src/lib/local-mode-core.ts no longer declares LOCAL_USER_ID as a string literal');
  assert.equal(LOCAL_USER_ID, match[1]);
});
