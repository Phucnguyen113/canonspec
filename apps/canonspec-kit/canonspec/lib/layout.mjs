// Which skill ships in which plugin, and where the plugins live in the kit source
// (apps/canonspec-kit/plugins/<name>/). The build, the tests and the evals read it from here.
import { join } from 'node:path';

export const PLUGINS = {
  canonspec: ['spec', 'client-qa', 'test-cases', 'test-run', 'test-results', 'change-request', 'setup'],
  'canonspec-dev': ['spec-grounding', 'spec-drift-guard', 'spec-audit'],
};

// Skills of the canonspec plugin before the agent-first rework (2026-11-25), and the skill that
// took over each. canonspec-dev is frozen with its text written against the old names; the
// addendum build maps them (lib/addendum.mjs LEGACY_RENAMES), and the legacy evals name them.
export const LEGACY_SKILLS = {
  'spec-driver': 'spec',
  'spec-authoring': 'spec',
  'spec-design': 'spec',
  'spec-adopt': 'spec',
  'qa-checklist': 'test-cases',
  'qa-run': 'test-run',
  'canonspec-setup': 'setup',
  'canonspec-server': 'setup',
};

// The marketplace (and the distribution repo) keeps the kit's name.
export const MARKETPLACE = 'canonspec-kit';

export function pluginOf(skill) {
  for (const [plugin, skills] of Object.entries(PLUGINS)) if (skills.includes(skill)) return plugin;
  throw new Error(`unknown skill ${skill}`);
}

// Relative to the kit root. A legacy skill name gives the path it had (the legacy experiments patch
// those files; on the current tree they no longer exist).
export function skillFile(skill) {
  const plugin = Object.hasOwn(LEGACY_SKILLS, skill) ? 'canonspec' : pluginOf(skill);
  return `plugins/${plugin}/skills/${skill}/SKILL.md`;
}

export function pluginDir(kitRoot, plugin) {
  if (!Object.hasOwn(PLUGINS, plugin)) throw new Error(`unknown plugin ${plugin}`);
  return join(kitRoot, 'plugins', plugin);
}
