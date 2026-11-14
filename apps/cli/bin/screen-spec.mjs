#!/usr/bin/env node
// Entry point. Checks the platform before loading anything else, then hands over to commands.mjs.
const [major] = process.versions.node.split('.').map(Number);
if (process.platform === 'win32' || major < 22) {
  process.stderr.write('screen-spec supports macOS and Linux with Node 22 or newer.\n');
  process.exit(1);
}
const { main } = await import('../lib/commands.mjs');
await main(process.argv.slice(2));
