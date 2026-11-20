import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGINS, MARKETPLACE, pluginOf, skillFile, pluginDir } from '../lib/layout.mjs';

const kitRoot = fileURLToPath(new URL('../../', import.meta.url));

test('PLUGINS holds exactly the 11 skills, each in one plugin', () => {
  assert.deepEqual(Object.keys(PLUGINS), ['canonspec', 'canonspec-dev']);
  assert.equal(PLUGINS.canonspec.length, 8);
  assert.equal(PLUGINS['canonspec-dev'].length, 3);
  const all = Object.values(PLUGINS).flat();
  assert.equal(new Set(all).size, 11, 'no skill is in both plugins');
  assert.equal(MARKETPLACE, 'canonspec-kit');
});

test('every skillFile exists in the source tree', () => {
  for (const s of Object.values(PLUGINS).flat()) {
    assert.ok(existsSync(join(kitRoot, skillFile(s))), `${s}: ${skillFile(s)}`);
  }
  assert.equal(skillFile('spec-audit'), 'plugins/canonspec-dev/skills/spec-audit/SKILL.md');
});

test('pluginOf names the owner and throws on an unknown skill', () => {
  assert.equal(pluginOf('spec-audit'), 'canonspec-dev');
  assert.equal(pluginOf('spec-driver'), 'canonspec');
  assert.throws(() => pluginOf('nope'), /unknown skill/);
});

test('pluginDir joins the kit root and rejects an unknown plugin', () => {
  assert.equal(pluginDir('/k', 'canonspec-dev'), join('/k', 'plugins', 'canonspec-dev'));
  assert.throws(() => pluginDir('/k', 'other'), /unknown plugin/);
});
