import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { npmCommand } from '../lib/npm.mjs';

const execPath = join('/', 'nodejs', 'node.exe');
const besideNode = join(dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');

test('npmCommand on POSIX is plain npm', () => {
  assert.deepEqual(npmCommand({ platform: 'darwin' }), { command: 'npm', args: [] });
  assert.deepEqual(npmCommand({ platform: 'linux' }), { command: 'npm', args: [] });
});

test('npmCommand on Windows runs npm_execpath through node when it exists', () => {
  const script = join('/', 'npm', 'bin', 'npm-cli.js');
  const got = npmCommand({ platform: 'win32', env: { npm_execpath: script }, execPath, exists: (p) => p === script });
  assert.deepEqual(got, { command: execPath, args: [script] });
});

test('npmCommand on Windows falls back to npm-cli.js beside node', () => {
  const got = npmCommand({
    platform: 'win32',
    env: { npm_execpath: join('/', 'x', 'yarn.cmd') },
    execPath,
    exists: (p) => p === besideNode,
  });
  assert.deepEqual(got, { command: execPath, args: [besideNode] });
});

test('npmCommand on Windows throws when npm is nowhere', () => {
  assert.throws(
    () => npmCommand({ platform: 'win32', env: {}, execPath, exists: () => false }),
    new Error(
      `Could not find npm next to Node in ${dirname(execPath)}. Reinstall Node 22.12 or newer, or run the canonspec-setup skill again.`,
    ),
  );
});

test('npmCommand on Windows ignores an npm_execpath that is pnpm or yarn, not npm', () => {
  for (const other of [join('/', 'pnpm', 'bin', 'pnpm.cjs'), join('/', 'yarn', 'bin', 'yarn.js')]) {
    const got = npmCommand({
      platform: 'win32',
      env: { npm_execpath: other },
      execPath,
      exists: (p) => p === other || p === besideNode,
    });
    assert.deepEqual(got, { command: execPath, args: [besideNode] }, other);
  }
  const cjs = join('/', 'npm', 'bin', 'npm-cli.cjs');
  assert.deepEqual(npmCommand({ platform: 'win32', env: { npm_execpath: cjs }, execPath, exists: () => true }), {
    command: execPath,
    args: [cjs],
  });
});
