import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { appEnvironment } from '../lib/app-env.mjs';
import { homePaths } from '../lib/paths.mjs';

const paths = homePaths('/data/home');
const distDir = '/opt/screen-spec/dist';
const secrets = {
  key: 'xfs_key',
  nextauthSecret: 'nextauth-secret',
  figmaKey: 'figma-key',
  actionsKey: 'actions-key',
  dbPassword: 'db-password',
  uiToken: 'ui-token',
};
const ports = { front: 3911, next: 40001, realtime: 40002, renderer: 40003 };
const databaseUrl = 'postgresql://postgres:pw@127.0.0.1:5433/screenspec';
const team = {
  version: 1,
  domain: 'spec.example.com',
  proxy: 'caddy',
  port: 3911,
  adminLogins: ['alice', 'bob-2'],
  githubClientId: 'Iv1.client',
  githubClientSecret: 'github-secret',
};

const base = () => ({ PATH: process.env.PATH, HOME: process.env.HOME });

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
    SCREEN_SPEC_LOCAL: '1',
    UPLOADS_DIR: '/data/home/uploads',
    RENDERER_WS_URL: 'ws://127.0.0.1:40003',
    RENDERER_STATUS_FILE: '/data/home/renderer-status',
    FIGMA_PLUGIN_DIST_DIR: join(distDir, 'figma-plugin'),
    FIGMA_PLUGIN_BUILD_ORIGIN: 'http://screen-spec-origin.invalid',
    REALTIME_PORT: '40002',
  };
  assert.deepEqual(env.realtime, shared);
  assert.deepEqual(env.next, {
    ...shared,
    PORT: '40001',
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: 'actions-key',
    SCREEN_SPEC_VIEWER_IIFE: join(distDir, 'viewer', 'viewer.iife.js'),
    SCREEN_SPEC_UI_TOKEN: 'ui-token',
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
    UPLOADS_DIR: '/data/home/uploads',
    RENDERER_WS_URL: 'ws://127.0.0.1:40003',
    RENDERER_STATUS_FILE: '/data/home/renderer-status',
    FIGMA_PLUGIN_DIST_DIR: join(distDir, 'figma-plugin'),
    FIGMA_PLUGIN_BUILD_ORIGIN: 'http://screen-spec-origin.invalid',
    REALTIME_PORT: '40002',
    MCP_ALLOWED_HOSTS: 'spec.example.com',
    MCP_TRUST_PROXY_HTTPS_HEADER: '1',
  };
  assert.deepEqual(env.realtime, shared);
  assert.deepEqual(env.next, {
    ...shared,
    PORT: '40001',
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: 'actions-key',
    SCREEN_SPEC_VIEWER_IIFE: join(distDir, 'viewer', 'viewer.iife.js'),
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

test('team env never has SCREEN_SPEC_LOCAL or the UI token', () => {
  const env = appEnvironment({ paths, distDir, secrets, ports, databaseUrl, team });
  for (const child of [env.next, env.realtime]) {
    assert.equal('SCREEN_SPEC_LOCAL' in child, false);
    assert.equal('SCREEN_SPEC_UI_TOKEN' in child, false);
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
