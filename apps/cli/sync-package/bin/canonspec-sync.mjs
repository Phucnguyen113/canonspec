#!/usr/bin/env node
// `npx canonspec-sync [--check] [--json]`: the team-mode half of `canonspec sync`, without the
// rest of the CLI. Checks the Node version before loading anything that might need a newer one.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  process.stderr.write(`canonspec-sync needs Node 22.12 or newer (this is ${process.versions.node}).\n`);
  process.exit(2);
}

const { SyncError, runSync, teamConnection } = await import('../lib/sync.mjs');

const args = process.argv.slice(2);
const known = new Set(['--check', '--json']);
const unknown = args.find((a) => !known.has(a));
if (unknown) {
  process.stderr.write(`canonspec-sync: unknown argument ${unknown}\nUsage: canonspec-sync [--check] [--json]\n`);
  process.exit(2);
}

process.exitCode = await runSync({
  cwd: process.cwd(),
  env: process.env,
  check: args.includes('--check'),
  json: args.includes('--json'),
  connect: async (config) => {
    if (config.mode === 'local') {
      throw new SyncError('this repository uses Canonspec in local mode; run canonspec sync instead');
    }
    return teamConnection(config, process.env);
  },
  print: (line) => console.log(line),
});
