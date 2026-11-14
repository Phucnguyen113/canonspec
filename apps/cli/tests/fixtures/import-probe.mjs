// Imports the module named on the command line and prints, as JSON, which heavy packages it
// pulled in and which process-wide handlers it installed. embedded-postgres brings exit-hook,
// which takes over SIGINT, SIGTERM and beforeExit in whatever process imports it.
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const heavy = new Set();
registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    const match = /\/node_modules\/(embedded-postgres|pg|exit-hook)\//.exec(resolved.url);
    if (match) heavy.add(match[1]);
    return resolved;
  },
});

await import(pathToFileURL(process.argv[2]).href);
process.stdout.write(
  JSON.stringify({
    heavy: [...heavy].sort(),
    listeners: Object.fromEntries(['SIGINT', 'SIGTERM', 'beforeExit', 'exit'].map((e) => [e, process.listenerCount(e)])),
  }),
);
