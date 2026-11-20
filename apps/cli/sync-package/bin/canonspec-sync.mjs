#!/usr/bin/env node
// `npx canonspec-sync [--check] [--json]`: the team-mode half of `canonspec sync`, without the
// rest of the CLI. `npx canonspec-sync agents-md [--dir <path>] [--check] [--remove]` is
// `canonspec agents-md`. Checks the Node version before loading anything that might need a newer one.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  process.stderr.write(`canonspec-sync needs Node 22.12 or newer (this is ${process.versions.node}).\n`);
  process.exit(2);
}

const SYNC_USAGE = 'Usage: canonspec-sync [--check] [--json] | canonspec-sync agents-md [--dir <path>] [--check] [--remove]';
const AGENTS_USAGE = 'Usage: canonspec-sync agents-md [--dir <path>] [--check] [--remove]';

if (process.argv[2] === 'agents-md') {
  const rest = process.argv.slice(3);
  const opts = { check: false, remove: false, dir: undefined };
  let bad = null;
  for (let i = 0; i < rest.length && !bad; i++) {
    const a = rest[i];
    if (a === '--check') opts.check = true;
    else if (a === '--remove') opts.remove = true;
    else if (a === '--dir' || a.startsWith('--dir=')) {
      const value = a === '--dir' ? rest[++i] : a.slice(6);
      if (!value || value.startsWith('--')) bad = '--dir needs a value';
      else opts.dir = value;
    } else bad = `unknown argument ${a}`;
  }
  if (bad) {
    process.stderr.write(`canonspec-sync: ${bad}\n${AGENTS_USAGE}\n`);
    process.exit(2);
  }
  const { AgentsMdError, runAgentsMd } = await import('../lib/agents-md.mjs');
  try {
    process.exitCode = runAgentsMd({ cwd: process.cwd(), ...opts, print: (line) => console.log(line) });
  } catch (err) {
    if (!(err instanceof AgentsMdError)) throw err;
    process.stderr.write(`canonspec-sync: ${err.message}\n`);
    process.exitCode = err.exitCode;
  }
  process.exit();
}

const { SyncError, runSync, teamConnection } = await import('../lib/sync.mjs');

const args = process.argv.slice(2);
const known = new Set(['--check', '--json']);
const unknown = args.find((a) => !known.has(a));
if (unknown) {
  process.stderr.write(`canonspec-sync: unknown argument ${unknown}\n${SYNC_USAGE}\n`);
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
