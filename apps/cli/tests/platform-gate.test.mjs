import assert from 'node:assert/strict';
import { test } from 'node:test';
import { platformProblem } from '../lib/platform-gate.mjs';

test('Node older than 22.12 names the running version and its path', () => {
  const m = platformProblem({ platform: 'win32', arch: 'x64', nodeVersion: '18.20.4', execPath: 'C:\\nvm4w\\nodejs\\node.exe' });
  assert.equal(m, 'canonspec needs Node 22.12 or newer, but it was started with Node 18.20.4 (C:\\nvm4w\\nodejs\\node.exe). ' +
    'Switch to Node 22.12 or newer, then restart this terminal or your coding agent. Or run the canonspec-setup skill again.');
});
test('Windows on ARM is pointed at team setup', () => {
  assert.equal(platformProblem({ platform: 'win32', arch: 'arm64', nodeVersion: '22.12.0', execPath: 'x' }),
    'canonspec runs on Windows x64 only; this machine is Windows arm64. Connect to a team server instead (the canonspec-setup skill, team setup).');
});
test('Windows x64, macOS and Linux with Node 22.12+ pass', () => {
  for (const platform of ['win32', 'darwin', 'linux']) assert.equal(platformProblem({ platform, arch: 'x64', nodeVersion: '22.12.0', execPath: 'x' }), null);
  assert.equal(platformProblem({ platform: 'darwin', arch: 'arm64', nodeVersion: '24.1.0', execPath: 'x' }), null);
});
test('22.11 is too old, the platform message wins over the version one', () => {
  assert.match(platformProblem({ platform: 'linux', arch: 'x64', nodeVersion: '22.11.0', execPath: 'x' }), /^canonspec needs Node 22\.12/);
  assert.match(platformProblem({ platform: 'win32', arch: 'arm64', nodeVersion: '18.0.0', execPath: 'x' }), /Windows x64 only/);
});
