import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The script only runs on Windows (CI job kit-windows); these checks guard its key guarantees anywhere.
const src = readFileSync(
  new URL('../../plugins/canonspec/skills/canonspec-setup/scripts/install-node.ps1', import.meta.url),
  'utf8',
);
const code = src
  .split('\n')
  .filter((l) => !l.trim().startsWith('#'))
  .join('\n');

test('install-node.ps1 never calls setx', () => {
  assert.doesNotMatch(code, /\bsetx\b/i);
});

test('install-node.ps1 writes the raw User Path as ExpandString and broadcasts the change', () => {
  assert.match(code, /DoNotExpandEnvironmentNames/);
  assert.match(code, /-PropertyType ExpandString/);
  assert.match(code, /SendMessageTimeout/);
  assert.match(src, /WM_SETTINGCHANGE/);
  assert.doesNotMatch(code, /SetEnvironmentVariable/);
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

// PowerShell 5.1 writes stdout in the console code page, which garbles a non-ASCII user name in
// the paths; \uXXXX escapes survive any code page and JSON.parse reads them back.
test('install-node.ps1 escapes every non-ASCII character in its JSON line as \\uXXXX', () => {
  assert.match(code, /\$json = \(\$result \| ConvertTo-Json -Compress\)/);
  assert.match(code, /\$json = \[regex\]::Replace\(\$json, '\[\^\\x00-\\x7F\]', \{ param\(\$m\) '\\u\{0:x4\}' -f \[int\]\[char\]\$m\.Value \}\)/);
  assert.match(code, /\[Console\]::Out\.WriteLine\(\$json\)/);
  assert.doesNotMatch(code, /WriteLine\(\(\$result \| ConvertTo-Json/);
});
