// Run bookkeeping for the scenario evals: the environment of the `claude` child, the user-level skills
// of the Claude config the session used, and telling infrastructure failures from agent behaviour.
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// Messages of a failed turn that say nothing about the agent: limits, API and network errors.
const INFRA_RE = /usage limit|limit reached|rate[ -]?limit|overloaded|api error|credit balance|out of credits|insufficient credits|quota|\b(?:429|500|502|503|504|529)\b|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|network error|request timed out|socket hang up/i;

const lastResult = (events) => events.findLast((e) => e.type === 'result');

// The environment of a `claude` child process (eval runs). A parent Claude Code session
// leaks its identity through CLAUDECODE and CLAUDE_* variables, so those go, except the two that let a
// batch run isolated from the user's ~/.claude: CLAUDE_CONFIG_DIR (a temp config dir) and
// CLAUDE_CODE_OAUTH_TOKEN (from `claude setup-token`, since a fresh config dir has no login).
export const CLAUDE_ENV_PASS_THROUGH = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN'];
export function claudeChildEnv(base = process.env, extra = {}) {
  const env = { ...base, ...extra };
  for (const k of Object.keys(env)) if ((k === 'CLAUDECODE' || k.startsWith('CLAUDE_')) && !CLAUDE_ENV_PASS_THROUGH.includes(k)) delete env[k];
  return env;
}

// The skill directories of the Claude config the eval sessions use (CLAUDE_CONFIG_DIR, else
// ~/.claude), read only. A session that lists one of these names loaded a user-level skill, which no
// arm has: run.mjs checkIsolation fails it.
export function userSkillNames(env = process.env) {
  const dir = join(env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'skills');
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink())).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

// turns: [{ code, signal, stderr, events }] as runScenario collects them. Returns the reason the run
// says nothing about the agent, or null:
//   - claude could not be started (spawn error);
//   - a turn has no init event (the CLI never got going);
//   - a turn was killed by the runner's timeout before it produced a result;
//   - a turn failed (error result, no result, or non-zero exit) with an API, limit or network message
//     in stderr, the result's errors[], or the text of an error result (is_error: the CLI's own
//     message). The final text of a result that is not an error is the agent's, and a scenario about
//     a failing server makes the agent write "500" or "ECONNRESET" there: it is never matched.
export function infraFailure(turns) {
  if (!turns.length) return 'no turn ran';
  for (const [i, t] of turns.entries()) {
    const n = i + 1;
    const stderr = t.stderr ?? '';
    if (t.code === -1 || /spawn error/.test(stderr)) return `turn ${n}: claude could not be started (${stderr.trim().slice(0, 160)})`;
    const events = t.events ?? [];
    if (!events.some((e) => e.type === 'system' && e.subtype === 'init')) return `turn ${n}: no init event (exit ${t.code}${t.signal ? `, ${t.signal}` : ''}) ${stderr.trim().slice(0, 160)}`.trim();
    const r = lastResult(events);
    if (!r && t.signal === 'SIGTERM') return `turn ${n}: timed out before a result`;
    const failed = !r || r.is_error || t.code !== 0;
    const errorText = r?.is_error && typeof r.result === 'string' ? r.result : '';
    const errors = (r?.errors ?? []).map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    const msg = `${errorText} ${errors} ${stderr}`.trim();
    if (failed && INFRA_RE.test(msg)) return `turn ${n}: ${msg.slice(0, 200)}`;
  }
  return null;
}
