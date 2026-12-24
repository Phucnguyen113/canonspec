// Throwaway git repositories for the import tests: a repo per temp dir, the ssot fixture at version 1 or 2.
import { execFile } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { promisify } from 'node:util';
import { fixtureAt } from '../fixture-at.mjs';

const run = promisify(execFile);
// A hook or wrapper may export these; they would point git at another repository.
for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete process.env[name];

export const git = async (cwd, ...args) => (await run('git', args, { cwd })).stdout.trim();

export async function init(cwd) {
  await git(cwd, 'init', '-q');
  await git(cwd, 'config', 'user.name', 'Test');
  await git(cwd, 'config', 'user.email', 'test@example.com');
  await git(cwd, 'config', 'commit.gpgsign', 'false');
  await git(cwd, 'config', 'core.autocrlf', 'false');
}

/** Commits everything; returns the new commit's sha. */
export async function commitAll(cwd, message) {
  await git(cwd, 'add', '-A');
  await git(cwd, 'commit', '-q', '-m', message);
  return git(cwd, 'rev-parse', 'HEAD');
}

/** Replaces `to` with the ssot fixture at `version`. */
export function copyFixture(version, to) {
  const from = fixtureAt(version);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  rmSync(from, { recursive: true, force: true });
}
