// The eight skills of the canonspec plugin, and where the plugin lives. Tests and evals use these.
export const SKILLS = Object.freeze(['change-request', 'client-qa', 'setup', 'spec', 'spec-rewrite', 'test-cases', 'test-results', 'test-run']);
export const PLUGIN_ROOT = new URL('../plugin/', import.meta.url);
