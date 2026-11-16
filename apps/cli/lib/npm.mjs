// How to run npm. On Windows npm is npm.cmd, and Node refuses to spawn a .cmd without a shell,
// so npm's own script runs through node there; elsewhere plain `npm` on PATH.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** `{ command, args }` to prefix an npm invocation: spawn(command, [...args, ...npmArgs]). */
export function npmCommand({ platform = process.platform, env = process.env, execPath = process.execPath, exists = existsSync } = {}) {
  if (platform !== 'win32') return { command: 'npm', args: [] };
  const fromNpm = env.npm_execpath;
  if (fromNpm && /npm-cli\.c?js$/.test(fromNpm) && exists(fromNpm)) return { command: execPath, args: [fromNpm] };
  const beside = join(dirname(execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (exists(beside)) return { command: execPath, args: [beside] };
  throw new Error(
    `Could not find npm next to Node in ${dirname(execPath)}. Reinstall Node 22.12 or newer, or run the canonspec-setup skill again.`,
  );
}
