// Arms: `base` = the kit's skills as of eb65775 (before the design-iteration skill change),
// `iter` = the kit at HEAD. Each is built into its own dist the way run.mjs builds one; both run
// against HEAD's fake server and fixture, so only the skills differ.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDist } from '../../../release/build-dist.mjs';

export const BASE_COMMIT = 'eb65775';
export const ARMS = ['base', 'iter'];

// kitRoot: apps/canonspec-kit of this worktree. Returns the dist directory of the arm.
export async function buildArm(arm, kitRoot, scratch) {
  let src = kitRoot;
  if (arm === 'base') {
    // Exported, never checked out: the worktree stays as it is.
    const out = join(scratch, `src-${arm}`);
    mkdirSync(out, { recursive: true });
    const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: kitRoot, encoding: 'utf8' }).trim();
    execFileSync('sh', ['-c', `git archive ${BASE_COMMIT} apps/agent-kit | tar -x -C "${out}"`], { cwd: repoRoot });
    src = join(out, 'apps', 'agent-kit');
  } else if (arm !== 'iter') throw new Error(`unknown arm ${arm}`);
  const config = JSON.parse(readFileSync(join(src, 'canonspec', 'kit.config.json'), 'utf8'));
  const dist = join(scratch, `dist-${arm}`);
  await buildDist(src, dist, config, { allowPlaceholder: true });
  return dist;
}
