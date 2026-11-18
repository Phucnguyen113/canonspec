// Workflow benchmark arms: what each session loads with --plugin-dir.
//   bare: no plugins.
//   sp:   the pinned superpowers checkout alone.
//   kit:  benchmark arm A (the canonspec-kit add-on beside the same superpowers checkout).
// Each arm is { pluginDirs, expectPlugins, armHash, kitCommit }, the shape run.mjs `checkIsolation`
// and the lifecycle runner consume.
import { join } from 'node:path';
import { buildArms, fetchSuperpowers, hashArm, kitCommit, SUPERPOWERS_REPO, SUPERPOWERS_TAG, TESTED_COMMIT } from '../benchmark/arms.mjs';

export const WORKFLOW_ARMS = ['bare', 'sp', 'kit'];

// superpowersTag / superpowersRepo / superpowersCommit are for tests (a local repository), as in buildArms.
export async function buildWorkflowArms(root, { arms = WORKFLOW_ARMS, superpowersTag = SUPERPOWERS_TAG, superpowersRepo = SUPERPOWERS_REPO, superpowersCommit } = {}) {
  const unknown = arms.filter((a) => !WORKFLOW_ARMS.includes(a));
  if (unknown.length) throw new Error(`unknown arm(s) ${unknown.join(', ')}; arms are ${WORKFLOW_ARMS.join(', ')}`);
  const sp = { superpowersTag, superpowersRepo, superpowersCommit };
  const out = {};
  for (const arm of arms) {
    if (arm === 'bare') out.bare = { pluginDirs: [], expectPlugins: [], armHash: null, kitCommit: null };
    else if (arm === 'sp') {
      const pin = superpowersCommit !== undefined ? superpowersCommit : superpowersTag === SUPERPOWERS_TAG && superpowersRepo === SUPERPOWERS_REPO ? TESTED_COMMIT : null;
      const dir = await fetchSuperpowers(superpowersTag, join(root, 'cache'), { repo: superpowersRepo, commit: pin });
      out.sp = { pluginDirs: [dir], expectPlugins: ['superpowers@inline'], armHash: hashArm([dir]), kitCommit: null };
    } else {
      const { A } = await buildArms(root, { arms: ['A'], ...sp });
      out.kit = { ...A, kitCommit: A.kitCommit ?? kitCommit() };
    }
  }
  return out;
}
