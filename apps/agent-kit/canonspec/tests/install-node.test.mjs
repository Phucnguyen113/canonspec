import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The script only runs on Windows (CI job kit-windows); these checks guard its key guarantees anywhere.
const src = readFileSync(
  new URL('../../skills/canonspec-setup/scripts/install-node.ps1', import.meta.url),
  'utf8',
);
const code = src
  .split('\n')
  .filter((l) => !l.trim().startsWith('#'))
  .join('\n');

test('install-node.ps1 never calls setx', () => {
  assert.doesNotMatch(code, /\bsetx\b/i);
});

test('install-node.ps1 edits the User Path through the .NET API', () => {
  assert.match(code, /SetEnvironmentVariable\(\s*'Path'\s*,\s*\$newPath\s*,\s*'User'\s*\)/);
  assert.match(code, /GetEnvironmentVariable\(\s*'Path'\s*,\s*'User'\s*\)/);
});

test('install-node.ps1 verifies the zip against SHASUMS256.txt with Get-FileHash', () => {
  assert.match(code, /SHASUMS256\.txt/);
  assert.match(code, /Get-FileHash[^\n]*SHA256/);
});

test('install-node.ps1 installs under LOCALAPPDATA Programs\\nodejs with a marker file', () => {
  assert.match(code, /\$env:LOCALAPPDATA\s+'Programs\\nodejs'/);
  assert.match(code, /\.canonspec-node/);
});

test('install-node.ps1 stays on Windows PowerShell 5.1 syntax', () => {
  assert.doesNotMatch(code, /\?\?|-Parallel/);
  assert.match(code, /Tls12/);
});
