// Which skill ships in which plugin, and where the plugins live in the kit source
// (apps/canonspec-kit/plugins/<name>/). The build, the tests and the evals read it from here.
import { join } from 'node:path';

export const PLUGINS = {
  canonspec: [
    'canonspec-setup',
    'canonspec-server',
    'spec-driver',
    'spec-authoring',
    'spec-adopt',
    'spec-design',
    'qa-checklist',
    'qa-run',
  ],
  'canonspec-dev': ['spec-grounding', 'spec-drift-guard', 'spec-audit'],
};

// The marketplace (and the distribution repo) keeps the kit's name.
export const MARKETPLACE = 'canonspec-kit';

export function pluginOf(skill) {
  for (const [plugin, skills] of Object.entries(PLUGINS)) if (skills.includes(skill)) return plugin;
  throw new Error(`unknown skill ${skill}`);
}

// Relative to the kit root.
export function skillFile(skill) {
  return `plugins/${pluginOf(skill)}/skills/${skill}/SKILL.md`;
}

export function pluginDir(kitRoot, plugin) {
  if (!Object.hasOwn(PLUGINS, plugin)) throw new Error(`unknown plugin ${plugin}`);
  return join(kitRoot, 'plugins', plugin);
}
