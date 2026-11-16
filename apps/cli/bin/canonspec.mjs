#!/usr/bin/env node
// Entry point. Checks the platform before loading anything else, then hands over to commands.mjs.
import { platformProblem } from '../lib/platform-gate.mjs';

const problem = platformProblem({
  platform: process.platform,
  arch: process.arch,
  nodeVersion: process.versions.node,
  execPath: process.execPath,
});
if (problem) {
  process.stderr.write(`${problem}\n`);
  process.exit(1);
}
const { main } = await import('../lib/commands.mjs');
await main(process.argv.slice(2));
