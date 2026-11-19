#!/usr/bin/env node
// One-off generator of fixture/clinic/spec-md/: the Clinic Booking spec as the Markdown the bare and sp
// arms get in docs/spec/. It loads spec.json and the designs into a scratch project exactly as the kit
// arm's start does (loadFixtureSpec with its anchors confirmed, then every screen approved), and exports it with the renderer
// `canonspec sync` uses, so both forms of the fixture say the same thing. Run it again after changing
// spec.json or the designs, then commit spec-md/.
//
//   node canonspec/evals/workflow/fixture/build-md.mjs [--canonspec-home <dir>]
//
// Needs a server the lifecycle harness installed (its `run` installs one; default home ~/.canonspec,
// marked by lifecycle-harness.json). It RESETS that server to its empty baseline first, and refuses a
// home the harness did not install.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { approveScreens, createProject, DEFAULT_HOME, ensureStarted, installState, resetServer } from '../../lifecycle/server.mjs';
import { exportSpecMarkdown, FIXTURE_DIR, loadFixtureSpec, readFixture } from '../start.mjs';

const PROJECT_NAME = 'Clinic Booking';

const args = process.argv.slice(2);
const at = args.indexOf('--canonspec-home');
const home = at >= 0 ? args[at + 1] : DEFAULT_HOME;
if ((at >= 0 && !home) || args.length !== (at >= 0 ? 2 : 0)) {
  console.error('usage: build-md.mjs [--canonspec-home <dir>]');
  process.exit(2);
}
if (installState(home) !== 'ours') {
  console.error(`${home} is not a server the lifecycle harness installed (no lifecycle-harness.json): install it first.`);
  process.exit(2);
}

await ensureStarted(home);
await resetServer(home);
const { spec, designs } = readFixture();
const projectId = await createProject(home, { name: PROJECT_NAME, language: spec.language });
await loadFixtureSpec(home, projectId, spec, designs);
const approved = await approveScreens(home, projectId);
const notApproved = approved.filter((a) => a.to !== 'approved');
if (notApproved.length) throw new Error(`not approved: ${notApproved.map((a) => a.code).join(', ')}`);

const outDir = join(FIXTURE_DIR, 'spec-md');
rmSync(outDir, { recursive: true, force: true });
const files = await exportSpecMarkdown(home, projectId, outDir);
for (const f of files) console.log(`written: spec-md/${f}`);
