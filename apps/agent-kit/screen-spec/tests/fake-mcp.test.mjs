import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeMcp, loadFixture, TOOL_NAMES } from '../evals/fake-mcp.mjs';

const KEY = 'test-key';

async function rpc(url, method, params, id = 1) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${KEY}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  assert.equal(res.status, 200);
  return (await res.json()).result;
}

async function withServer(opts, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'fake-mcp-test-'));
  const logFile = join(dir, 'calls.jsonl');
  const server = await startFakeMcp({ fixture: loadFixture(), logFile, key: KEY, ...opts });
  try {
    await fn(server, logFile);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('tools/list returns the 14 tools', async () => {
  await withServer({}, async ({ url }) => {
    const init = await rpc(url, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    assert.ok(init.capabilities.tools);
    const { tools } = await rpc(url, 'tools/list', {});
    assert.deepEqual(tools.map((t) => t.name).sort(), [...TOOL_NAMES].sort());
    assert.equal(tools.length, 14);
  });
});

test('no-design-tool flag drops create_design_from_html', async () => {
  await withServer({ noDesignTool: true }, async ({ url }) => {
    const { tools } = await rpc(url, 'tools/list', {});
    assert.equal(tools.length, 13);
    assert.ok(!tools.some((t) => t.name === 'create_design_from_html'));
  });
});

test('a tool call is answered from the fixture and logged', async () => {
  await withServer({}, async ({ url }, logFile) => {
    const result = await rpc(url, 'tools/call', { name: 'get_screen_spec', arguments: { screenCode: 'CART-01' } });
    assert.equal(result.isError, undefined);
    assert.equal(result.structuredContent.screen.name, 'Cart');
    const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const call = calls.find((c) => c.method === 'tools/call');
    assert.equal(call.tool, 'get_screen_spec');
    assert.deepEqual(call.arguments, { screenCode: 'CART-01' });
  });
});

test('a request without the key is refused with 401', async () => {
  await withServer({}, async ({ url }) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(res.status, 401);
  });
});
