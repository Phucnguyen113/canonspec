// The marketplace files at the repo root: Claude Code reads .claude-plugin/marketplace.json, Codex reads
// .agents/plugins/marketplace.json. Both must point at the canonspec plugin folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PLUGIN_ROOT } from '../lib/skills.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const readJson = (rel) => JSON.parse(readFileSync(path.join(repoRoot, rel), 'utf8'));
const pluginJson = (rel) => JSON.parse(readFileSync(new URL(rel, PLUGIN_ROOT), 'utf8'));

test('Claude marketplace lists exactly the canonspec plugin', () => {
  const market = readJson('.claude-plugin/marketplace.json');
  assert.equal(market.name, 'canonspec');
  assert.equal(market.owner.name, 'Canonspec');
  assert.equal(market.plugins.length, 1);
  assert.deepEqual(market.plugins[0], {
    name: 'canonspec',
    description: pluginJson('.claude-plugin/plugin.json').description,
    source: './apps/skills/plugin',
    author: { name: 'Canonspec' },
    homepage: 'https://github.com/Phucnguyen113/canonspec',
    repository: 'https://github.com/Phucnguyen113/canonspec',
    license: 'MIT',
  });
});

test('Codex marketplace lists exactly the canonspec plugin', () => {
  const market = readJson('.agents/plugins/marketplace.json');
  assert.equal(market.name, 'canonspec');
  assert.equal(market.interface.displayName, 'Canonspec');
  assert.deepEqual(market.plugins, [
    {
      name: 'canonspec',
      source: { source: 'local', path: './apps/skills/plugin' },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Developer Tools',
    },
  ]);
});

test('both marketplace sources resolve from the repo root to the plugin folder', () => {
  const claude = readJson('.claude-plugin/marketplace.json').plugins[0].source;
  const codex = readJson('.agents/plugins/marketplace.json').plugins[0].source.path;
  assert.equal(path.resolve(repoRoot, claude), path.resolve(repoRoot, 'apps/skills/plugin'));
  assert.equal(path.resolve(repoRoot, codex), path.resolve(repoRoot, 'apps/skills/plugin'));
  assert.ok(existsSync(path.join(repoRoot, claude, '.claude-plugin', 'plugin.json')));
  assert.ok(existsSync(path.join(repoRoot, codex, '.codex-plugin', 'plugin.json')));
});
