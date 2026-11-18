// Stands in for `canonspec __launcher` in the bridge tests. It takes the real launcher lock and
// follows the server.json contract (pid at lock time, port only once serving), then serves health
// and a scripted /api/mcp:
//   initialize    -> JSON, sets mcp-session-id
//   slow          -> JSON after 200 ms
//   stream        -> SSE: a progress notification, then the result
//   crash         -> stops serving (server.json cleared, lock released), answers 500, exits
//   anything else -> JSON
//   no id         -> 202, no body
// Every result echoes what the bridge sent, so tests can check headers and which server answered.
import http from 'node:http';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { homePaths } from '../../lib/paths.mjs';
import { acquireLock, readState, writeState } from '../../lib/state.mjs';

const paths = homePaths(process.env.CANONSPEC_HOME);
const version = process.env.FAKE_VERSION;
const bootMs = Number(process.env.FAKE_BOOT_MS ?? 300);

const lock = acquireLock(paths);
if (!lock) process.exit(0);
appendFileSync(join(paths.home, 'launches'), `${process.pid}\n`);
const key = readState(paths)?.key ?? 'xfs_fake_key';
writeState(paths, { pid: process.pid, port: undefined, key });

const sessionId = `session-${process.pid}`;
const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/__canonspec/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ version }));
    return;
  }
  // Windows has no SIGTERM to catch: stopServer asks over HTTP, as the real front proxy allows.
  if (req.method === 'POST' && req.url === '/__canonspec/stop') {
    if (req.headers['x-canonspec-stop'] !== key) {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(202, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify({ stopping: true }), () => shutdown());
    return;
  }
  if (req.method !== 'POST' || req.url !== '/api/mcp') {
    res.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  if (req.headers.authorization !== `Bearer ${key}`) {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Unauthorized' } }));
    return;
  }
  const message = JSON.parse(body);
  if (message.id === undefined) {
    res.writeHead(202).end();
    return;
  }
  const result = {
    jsonrpc: '2.0',
    id: message.id,
    result: {
      method: message.method,
      version,
      pid: process.pid,
      session: req.headers['mcp-session-id'] ?? null,
      accept: req.headers.accept,
      contentType: req.headers['content-type'],
    },
  };
  if (message.method === 'crash') {
    stop();
    res.writeHead(500, { 'content-type': 'text/plain', connection: 'close' });
    res.end('crashed', () => process.exit(0));
    return;
  }
  if (message.method === 'stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const progress = { jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } };
    res.write(`event: message\ndata: ${JSON.stringify(progress)}\n\n`);
    await new Promise((r) => setTimeout(r, 50));
    // Pretty-printed across several data: lines, which SSE joins with newlines.
    const lines = JSON.stringify(result, null, 2).split('\n').map((l) => `data: ${l}`).join('\n');
    res.end(`event: message\n${lines}\n\n`);
    return;
  }
  if (message.method === 'slow') await new Promise((r) => setTimeout(r, 200));
  const headers = { 'content-type': 'application/json' };
  if (message.method === 'initialize') headers['mcp-session-id'] = sessionId;
  res.writeHead(200, headers);
  res.end(JSON.stringify(result));
});

await new Promise((r) => setTimeout(r, bootMs));
server.listen(0, '127.0.0.1', () => {
  writeState(paths, { pid: process.pid, port: server.address().port, version });
});

function stop() {
  writeState(paths, { pid: undefined, port: undefined });
  lock.release();
}

function shutdown() {
  server.closeAllConnections();
  server.close();
  stop();
  process.exit(0);
}

process.on('SIGTERM', shutdown);
