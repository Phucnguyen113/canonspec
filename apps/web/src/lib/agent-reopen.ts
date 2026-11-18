import { localModeEnabled } from '@/lib/local-mode-core';

/**
 * Whether an agent may reopen an approved screen in this project. The only place the rule lives:
 * a local install is one owner, so agents can always reopen; otherwise the project switch decides.
 */
export function effectiveAllowAgentReopen(
  project: { allowAgentReopen: boolean },
  env: Record<string, string | undefined> = process.env,
): boolean {
  return localModeEnabled(env) || project.allowAgentReopen;
}
