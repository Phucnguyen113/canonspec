// Helpers shared by scripts/instance-{export,import}.ts.
import path from 'node:path';
import { BackupError } from './errors';

/** Resolves a user-supplied path (or the directory itself when `p` is undefined) against the
 * directory pnpm was invoked from. `pnpm --filter web …` runs the script with cwd apps/web, but
 * sets INIT_CWD to the shell's directory (the repo root when using the root alias). */
export function resolveFromInvocation(
  p: string | undefined,
  env: Record<string, string | undefined> = process.env,
  cwd: string = process.cwd(),
): string {
  const base = env.INIT_CWD || cwd;
  return p === undefined ? path.resolve(base) : path.resolve(base, p);
}

/** Loads apps/web/.env. Variables already set in the environment win (process.loadEnvFile
 * never overrides them). */
export function loadWebEnv(envFile: string): void {
  try {
    process.loadEnvFile(envFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    throw new BackupError('apps/web/.env not found — create it first (see docs/deployment.md).');
  }
}
