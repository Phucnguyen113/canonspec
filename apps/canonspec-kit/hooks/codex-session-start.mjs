#!/usr/bin/env node
// Codex SessionStart hook of each Canonspec plugin, installed at user level: the installer copies
// this file and the plugin's rendered addendum parts (addendum-<n>.md) to
// ~/.canonspec/kit/<plugin>/ (canonspec, canonspec-dev) and registers one entry per plugin in
// $CODEX_HOME/hooks.json. (Codex can also load hooks bundled in a plugin; each .codex-plugin sets
// "hooks": {} to keep that off, and the Codex trial decides whether to switch.)
//
// Codex sends one JSON object on stdin; its "cwd" is the session's working directory.
// In a repository with .canonspec.json (found at or above cwd, up to the first directory
// that has .git, as hooks/session-start does) it prints
//   {"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"..."}}
// with every part next to this file, then, when session-brief.mjs sits next to it (the canonspec
// plugin's copy), the project's state from `canonspec brief --quiet`. Anything else prints nothing:
// a hook must never break the session, so every failure is silent and the exit code is 0.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

function hasCanonspec(start) {
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, '.canonspec.json'))) return true;
    if (existsSync(join(dir, '.git'))) return false;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

function addendum(dir) {
  return readdirSync(dir)
    .map((f) => /^addendum-(\d+)\.md$/.exec(f))
    .filter(Boolean)
    .sort((a, b) => Number(a[1]) - Number(b[1]))
    .map((m) => readFileSync(join(dir, m[0]), 'utf8').trimEnd())
    .join('\n\n');
}

try {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const cwd = input?.cwd;
  if (typeof cwd === 'string' && cwd !== '' && hasCanonspec(cwd)) {
    const here = dirname(fileURLToPath(import.meta.url));
    let additionalContext = addendum(here);
    if (additionalContext && existsSync(join(here, 'session-brief.mjs'))) {
      const brief = await import('./session-brief.mjs').then((m) => m.briefContext(cwd), () => '');
      if (brief) additionalContext += `\n\n${brief}`;
    }
    if (additionalContext) {
      process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } }) + '\n');
    }
  }
} catch {
  // No stdin, not JSON, unreadable files: inject nothing.
}
