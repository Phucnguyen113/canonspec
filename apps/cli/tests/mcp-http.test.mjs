import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, describe, it } from 'node:test';
import { McpHttpError, callMcpTool, callMcpToolResult, listMcpTools, resultText, sseMessages } from '../lib/mcp-http.mjs';

const KEY = 'sekrit-key-123';
let server;
let endpoint;
let handler;
let seen;

before(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen = { headers: req.headers, body: raw ? JSON.parse(raw) : null };
      handler(req, res);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${server.address().port}/api/mcp`;
});
after(() => new Promise((resolve) => server.close(resolve)));

const json = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};
const ok = (result) => ({ jsonrpc: '2.0', id: 1, result });
const reject = async (promise, kind) => {
  const err = await promise.then(() => null, (e) => e);
  assert.ok(err instanceof McpHttpError, `expected McpHttpError, got ${err}`);
  assert.equal(err.kind, kind);
  assert.ok(!err.message.includes(KEY), 'the key must not appear in the message');
  return err;
};

describe('callMcpTool', () => {
  it('returns structuredContent from a JSON reply and sends the request headers', async () => {
    handler = (_req, res) => json(res, 200, ok({ structuredContent: { projects: [1] } }));
    assert.deepEqual(await callMcpTool({ endpoint, key: KEY }, 'list_projects', { a: 1 }), { projects: [1] });
    assert.equal(seen.headers.authorization, `Bearer ${KEY}`);
    assert.match(seen.headers.accept, /text\/event-stream/);
    assert.equal(seen.body.method, 'tools/call');
    assert.deepEqual(seen.body.params, { name: 'list_projects', arguments: { a: 1 } });
  });

  it('falls back to the parsed text content', async () => {
    handler = (_req, res) => json(res, 200, ok({ content: [{ type: 'text', text: '{"x":2}' }] }));
    assert.deepEqual(await callMcpTool({ endpoint, key: KEY }, 't'), { x: 2 });
  });

  it('reads an SSE reply', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`event: message\ndata: ${JSON.stringify(ok({ structuredContent: { y: 3 } }))}\n\n`);
    };
    assert.deepEqual(await callMcpTool({ endpoint, key: KEY }, 't'), { y: 3 });
  });

  it('maps 401 and 403 to unauthorized', async () => {
    for (const status of [401, 403]) {
      handler = (_req, res) => json(res, status, { error: 'no' });
      await reject(callMcpTool({ endpoint, key: KEY }, 't'), 'unauthorized');
    }
  });

  it('maps other non-2xx to server, without echoing the key', async () => {
    handler = (_req, res) => {
      res.writeHead(500);
      res.end(`boom ${KEY}`);
    };
    const err = await reject(callMcpTool({ endpoint, key: KEY }, 't'), 'server');
    assert.match(err.message, /500/);
  });

  it('maps a JSON-RPC error to server', async () => {
    handler = (_req, res) => json(res, 200, { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'bad args' } });
    const err = await reject(callMcpTool({ endpoint, key: KEY }, 't'), 'server');
    assert.match(err.message, /bad args/);
  });

  it('maps an empty stream to server', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('');
    };
    await reject(callMcpTool({ endpoint, key: KEY }, 't'), 'server');
  });

  it('maps isError results to tool with the tool text', async () => {
    handler = (_req, res) => json(res, 200, ok({ isError: true, content: [{ type: 'text', text: 'project not found' }] }));
    const err = await reject(callMcpTool({ endpoint, key: KEY }, 't'), 'tool');
    assert.match(err.message, /project not found/);
  });

  it('maps a refused connection to unreachable', async () => {
    const probe = createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const { port } = probe.address();
    await new Promise((resolve) => probe.close(resolve));
    await reject(callMcpTool({ endpoint: `http://127.0.0.1:${port}/api/mcp`, key: KEY }, 't'), 'unreachable');
  });

  it('gives up after timeoutMs with an unreachable error that says so', async () => {
    let timer;
    handler = (_req, res) => {
      timer = setTimeout(() => json(res, 200, ok({ structuredContent: {} })), 2000);
    };
    const err = await reject(callMcpTool({ endpoint, key: KEY }, 't', {}, fetch, { timeoutMs: 50 }), 'unreachable');
    clearTimeout(timer);
    assert.match(err.message, /did not answer within 0\.05 s/);
  });

  it('does not leak the key when the fetch error mentions it', async () => {
    const failing = async () => {
      throw new TypeError(`fetch failed for Bearer ${KEY}`);
    };
    await reject(callMcpTool({ endpoint, key: KEY }, 't', {}, failing), 'unreachable');
  });
});

describe('callMcpToolResult', () => {
  it('returns the whole result, text and structured', async () => {
    const result = { content: [{ type: 'text', text: 'line 1' }, { type: 'image', data: 'x' }, { type: 'text', text: 'line 2' }], structuredContent: { n: 1 } };
    handler = (_req, res) => json(res, 200, ok(result));
    const got = await callMcpToolResult({ endpoint, key: KEY }, 't', { a: 1 });
    assert.deepEqual(got, result);
    assert.equal(resultText(got), 'line 1\nline 2');
  });

  it('throws a tool error for isError', async () => {
    handler = (_req, res) => json(res, 200, ok({ isError: true, content: [{ type: 'text', text: 'no such screen' }] }));
    const err = await reject(callMcpToolResult({ endpoint, key: KEY }, 't'), 'tool');
    assert.match(err.message, /no such screen/);
  });
});

describe('listMcpTools', () => {
  it('sends tools/list and follows the cursor', async () => {
    const pages = [];
    handler = (_req, res) => {
      pages.push(seen.body.params);
      if (!seen.body.params.cursor) json(res, 200, ok({ tools: [{ name: 'a' }], nextCursor: 'p2' }));
      else json(res, 200, ok({ tools: [{ name: 'b' }] }));
    };
    const tools = await listMcpTools({ endpoint, key: KEY });
    assert.deepEqual(tools.map((t) => t.name), ['a', 'b']);
    assert.deepEqual(pages, [{}, { cursor: 'p2' }]);
    assert.equal(seen.body.method, 'tools/list');
    assert.equal(seen.headers.authorization, `Bearer ${KEY}`);
  });

  it('reads an SSE reply', async () => {
    handler = (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`event: message\ndata: ${JSON.stringify(ok({ tools: [{ name: 'x' }] }))}\n\n`);
    };
    assert.deepEqual(await listMcpTools({ endpoint, key: KEY }), [{ name: 'x' }]);
  });

  it('stops on a repeated cursor', async () => {
    handler = (_req, res) => json(res, 200, ok({ tools: [{ name: 'a' }], nextCursor: 'same' }));
    await reject(listMcpTools({ endpoint, key: KEY }), 'server');
  });

  it('maps 401 to unauthorized and a bad reply to server', async () => {
    handler = (_req, res) => json(res, 401, {});
    await reject(listMcpTools({ endpoint, key: KEY }), 'unauthorized');
    handler = (_req, res) => json(res, 200, ok({ nope: 1 }));
    await reject(listMcpTools({ endpoint, key: KEY }), 'server');
  });
});

describe('sseMessages', () => {
  it('joins data lines and handles CRLF', async () => {
    const out = [];
    for await (const m of sseMessages([Buffer.from('data: {"a":\r\ndata: 1}\r\n\r\ndata:{"b":2}\n\n')])) out.push(m);
    assert.deepEqual(out, [{ a: 1 }, { b: 2 }]);
  });
});
