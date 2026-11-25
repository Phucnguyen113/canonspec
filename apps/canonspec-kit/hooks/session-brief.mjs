#!/usr/bin/env node
// SessionStart hook of the canonspec plugin: adds the project's state ("Canonspec brief") to the
// session, from `canonspec brief --quiet`, in a repository with .canonspec.json. The static router
// comes from hooks/session-start (bash); this one is separate because it runs a program.
//
// A hook must never break or slow the session: every failure is silent (no output, exit 0) and the
// CLI gets BRIEF_TIMEOUT_MS. No PATH lookup for node or the CLI: a SessionStart:startup hook can run
// with a broken or empty PATH (anthropics/claude-code#43127). The CLI is the local runtime's script
// (CANONSPEC_HOME, default ~/.canonspec; the same install the setup skill makes), run with the Node
// running this hook, which also works on Windows where .bin/canonspec is a shell script. It reads
// .canonspec.json itself, so a team repository works too when the runtime is installed. Nothing is
// downloaded here (no npx).
//
// Claude Code runs it from hooks.json; the Codex hook (codex-session-start.mjs) imports briefContext().
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BRIEF_TIMEOUT_MS = 6000;
// The brief is a few lines; a runaway output must not flood the context.
export const BRIEF_MAX_CHARS = 4000;
export const BRIEF_HEADING = 'Canonspec brief (project state at session start; read live before acting on it):';

/** The repository root holding .canonspec.json at or above dir (up to the first .git), or null. */
export function findCanonspecRoot(start) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, '.canonspec.json'))) return dir;
    if (existsSync(join(dir, '.git'))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The local runtime's CLI script, or null when it is not installed. */
export function cliScript(env = process.env) {
  const home = env.CANONSPEC_HOME || join(env.HOME || env.USERPROFILE || homedir(), '.canonspec');
  const script = join(home, 'runtime', 'node_modules', 'canonspec', 'bin', 'canonspec.mjs');
  return existsSync(script) ? script : null;
}

/** The additionalContext text for cwd, or '' (no repository, no CLI, an error, a timeout, nothing to say). */
export function briefContext(cwd, { env = process.env, run = spawnSync, script = cliScript(env) } = {}) {
  try {
    if (typeof cwd !== 'string' || cwd === '' || !script) return '';
    const root = findCanonspecRoot(cwd);
    if (!root) return '';
    const r = run(process.execPath, [script, 'brief', '--quiet'], { cwd: root, env, encoding: 'utf8', timeout: BRIEF_TIMEOUT_MS, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    if (!r || r.error || r.status !== 0 || typeof r.stdout !== 'string') return '';
    let text = r.stdout.replace(/\r\n/g, '\n').trim();
    if (!text) return '';
    if (text.length > BRIEF_MAX_CHARS) text = `${text.slice(0, BRIEF_MAX_CHARS)}\n… (cut; run \`canonspec brief\` for the rest)`;
    return `${BRIEF_HEADING}\n${text}`;
  } catch {
    return '';
  }
}

function readCwd() {
  if (process.env.CLAUDE_PROJECT_DIR) return process.env.CLAUDE_PROJECT_DIR;
  try {
    return JSON.parse(readFileSync(0, 'utf8'))?.cwd;
  } catch {
    return undefined;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const additionalContext = briefContext(readCwd());
  if (additionalContext) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }) + '\n');
  }
}
