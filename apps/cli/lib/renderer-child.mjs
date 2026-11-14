// Child process: runs the renderer WebSocket endpoint on loopback only.
// Usage: node renderer-child.mjs <rendererDir> <port>
// Never uses server.mjs's own main (it binds 0.0.0.0).
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [rendererDir, portArg] = process.argv.slice(2);
const { createRendererServer, installProcessGuards } = await import(
  pathToFileURL(join(rendererDir, 'server.mjs')).href
);
const renderer = createRendererServer();
installProcessGuards(renderer);
const { port } = await renderer.listen(Number(portArg), '127.0.0.1');
process.send?.({ listening: port });
const shutdown = () => renderer.close().then(() => process.exit(0));
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
process.once('disconnect', shutdown);
