import { localModeEnabled } from '@/lib/local-mode-core';

/** What an agent is told when the project switch is off. Shared by the tool's early check and the in-transaction recheck. */
export const AGENT_REOPEN_REFUSED_MESSAGE =
  'This project does not let agents reopen approved screens. A maintainer can turn it on in the project settings, or reopen the screen in the app.';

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
