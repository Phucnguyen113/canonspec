import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEGACY_SKILLS, PLUGINS, MARKETPLACE, pluginOf, skillFile, pluginDir } from '../lib/layout.mjs';

const kitRoot = fileURLToPath(new URL('../../', import.meta.url));

test('PLUGINS holds exactly the 10 skills, each in one plugin', () => {
  assert.deepEqual(Object.keys(PLUGINS), ['canonspec', 'canonspec-dev']);
  assert.deepEqual(PLUGINS.canonspec, ['spec', 'client-qa', 'test-cases', 'test-run', 'test-results', 'change-request', 'setup']);
  assert.equal(PLUGINS['canonspec-dev'].length, 3);
  const all = Object.values(PLUGINS).flat();
  assert.equal(new Set(all).size, 10, 'no skill is in both plugins');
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
  assert.equal(pluginOf('spec'), 'canonspec');
  assert.throws(() => pluginOf('nope'), /unknown skill/);
  assert.throws(() => pluginOf('spec-driver'), /unknown skill/, 'a skill the rework dropped');
});

test('LEGACY_SKILLS maps every dropped skill to a skill of the canonspec plugin', () => {
  assert.deepEqual(Object.keys(LEGACY_SKILLS).sort(), ['canonspec-server', 'canonspec-setup', 'qa-checklist', 'qa-run', 'spec-adopt', 'spec-authoring', 'spec-design', 'spec-driver']);
  for (const [old, now] of Object.entries(LEGACY_SKILLS)) {
    assert.ok(PLUGINS.canonspec.includes(now), `${old} → ${now}`);
    assert.ok(!existsSync(join(kitRoot, 'plugins', 'canonspec', 'skills', old)), `${old} is gone`);
  }
});

test('pluginDir joins the kit root and rejects an unknown plugin', () => {
  assert.equal(pluginDir('/k', 'canonspec-dev'), join('/k', 'plugins', 'canonspec-dev'));
  assert.throws(() => pluginDir('/k', 'other'), /unknown plugin/);
});
