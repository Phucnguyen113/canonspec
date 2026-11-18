import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { appEnvironment, systemEnv } from '../lib/app-env.mjs';
import { homePaths } from '../lib/paths.mjs';

const paths = homePaths('/data/home');
const distDir = '/opt/canonspec/dist';
const secrets = {
  key: 'xfs_key',
  nextauthSecret: 'nextauth-secret',
  figmaKey: 'figma-key',
  actionsKey: 'actions-key',
  dbPassword: 'db-password',
  uiToken: 'ui-token',
};
const ports = { front: 3911, next: 40001, realtime: 40002, renderer: 40003 };
const databaseUrl = 'postgresql://postgres:pw@127.0.0.1:5433/canonspec';
const team = {
  version: 1,
  domain: 'spec.example.com',
  proxy: 'caddy',
  port: 3911,
  adminLogins: ['alice', 'bob-2'],
  githubClientId: 'Iv1.client',
  githubClientSecret: 'github-secret',
};

// What every child inherits from the launcher's environment (PATH and HOME; on Windows also the
// system variables, see systemEnv).
const base = () => systemEnv();

// Pinned from runLauncher's inline env before it moved into appEnvironment: local mode must not
// change.
test('local env is unchanged', () => {
  const env = appEnvironment({ paths, distDir, secrets, ports, databaseUrl });
  const shared = {
    ...base(),
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    DATABASE_URL: databaseUrl,
    NEXTAUTH_URL: 'http://127.0.0.1:3911',
    NEXTAUTH_SECRET: 'nextauth-secret',
    FIGMA_TOKEN_ENCRYPTION_KEY: 'figma-key',
    CANONSPEC_LOCAL: '1',
    UPLOADS_DIR: paths.uploads,
    RENDERER_WS_URL: 'ws://127.0.0.1:40003',
    RENDERER_STATUS_FILE: paths.rendererStatusFile,
    FIGMA_PLUGIN_DIST_DIR: join(distDir, 'figma-plugin'),
    FIGMA_PLUGIN_BUILD_ORIGIN: 'http://canonspec-origin.invalid',
    REALTIME_PORT: '40002',
  };
  assert.deepEqual(env.realtime, shared);
  assert.deepEqual(env.next, {
    ...shared,
    PORT: '40001',
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: 'actions-key',
    CANONSPEC_VIEWER_IIFE: join(distDir, 'viewer', 'viewer.iife.js'),
    CANONSPEC_UI_TOKEN: 'ui-token',
  });
});

test('team env', () => {
  const env = appEnvironment({ paths, distDir, secrets, ports, databaseUrl, team });
  const shared = {
    ...base(),
    NODE_ENV: 'production',
    HOSTNAME: '127.0.0.1',
    DATABASE_URL: databaseUrl,
    NEXTAUTH_URL: 'https://spec.example.com',
    NEXTAUTH_SECRET: 'nextauth-secret',
    FIGMA_TOKEN_ENCRYPTION_KEY: 'figma-key',
    UPLOADS_DIR: paths.uploads,
    RENDERER_WS_URL: 'ws://127.0.0.1:40003',
    RENDERER_STATUS_FILE: paths.rendererStatusFile,
    FIGMA_PLUGIN_DIST_DIR: join(distDir, 'figma-plugin'),
    FIGMA_PLUGIN_BUILD_ORIGIN: 'http://canonspec-origin.invalid',
    REALTIME_PORT: '40002',
    MCP_ALLOWED_HOSTS: 'spec.example.com',
    MCP_TRUST_PROXY_HTTPS_HEADER: '1',
  };
  assert.deepEqual(env.realtime, shared);
  assert.deepEqual(env.next, {
    ...shared,
    PORT: '40001',
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: 'actions-key',
    CANONSPEC_VIEWER_IIFE: join(distDir, 'viewer', 'viewer.iife.js'),
    GITHUB_CLIENT_ID: 'Iv1.client',
    GITHUB_CLIENT_SECRET: 'github-secret',
    ADMIN_GITHUB_LOGINS: 'alice,bob-2',
  });
});

test('realtime never gets the GitHub secret', () => {
  const env = appEnvironment({ paths, distDir, secrets, ports, databaseUrl, team });
  for (const name of ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET', 'ADMIN_GITHUB_LOGINS']) {
    assert.equal(name in env.realtime, false, name);
  }
  assert.equal(Object.values(env.realtime).includes('github-secret'), false);
});

test('team env never has CANONSPEC_LOCAL or the UI token', () => {
  const env = appEnvironment({ paths, distDir, secrets, ports, databaseUrl, team });
  for (const child of [env.next, env.realtime]) {
    assert.equal('CANONSPEC_LOCAL' in child, false);
    assert.equal('CANONSPEC_UI_TOKEN' in child, false);
    assert.equal(Object.values(child).includes('ui-token'), false);
  }
});

test('every value is a string and unset base variables are left out', () => {
  const saved = process.env.HOME;
  delete process.env.HOME;
  try {
    for (const t of [null, team]) {
      const env = appEnvironment({ paths, distDir, secrets, ports, databaseUrl, team: t });
      for (const child of [env.next, env.realtime]) {
        assert.equal('HOME' in child, false);
        for (const [k, v] of Object.entries(child)) assert.equal(typeof v, 'string', k);
      }
    }
  } finally {
    if (saved !== undefined) process.env.HOME = saved;
  }
});

test('systemEnv on Windows keeps SystemRoot, TEMP and the profile folders', () => {
  const env = { PATH: 'p', SystemRoot: 'C:\\Windows', TEMP: 't', USERPROFILE: 'u', FOO: 'x' };
  assert.deepEqual(systemEnv({ env, platform: 'win32' }), { PATH: 'p', SystemRoot: 'C:\\Windows', TEMP: 't', USERPROFILE: 'u' });
});

test('systemEnv on macOS is PATH and HOME only', () => {
  const env = { PATH: 'p', HOME: 'h', SystemRoot: 'C:\\Windows', FOO: 'x' };
  assert.deepEqual(systemEnv({ env, platform: 'darwin' }), { PATH: 'p', HOME: 'h' });
});

test('appEnvironment passes SystemRoot to both children on Windows', () => {
  const system = systemEnv({ env: { PATH: 'p', SystemRoot: 'C:\\Windows' }, platform: 'win32' });
  const { next, realtime } = appEnvironment({ paths, distDir, secrets, ports, databaseUrl, system });
  assert.equal(next.SystemRoot, 'C:\\Windows');
  assert.equal(realtime.SystemRoot, 'C:\\Windows');
});
