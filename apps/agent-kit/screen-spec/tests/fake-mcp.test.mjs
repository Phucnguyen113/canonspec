import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeMcp, loadFixture, applyFixturePatch, TOOL_NAMES } from '../evals/fake-mcp.mjs';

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

test('tools/list returns the 18 tools', async () => {
  await withServer({}, async ({ url }) => {
    const init = await rpc(url, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    assert.ok(init.capabilities.tools);
    const { tools } = await rpc(url, 'tools/list', {});
    assert.deepEqual(tools.map((t) => t.name).sort(), [...TOOL_NAMES].sort());
    assert.equal(tools.length, 18);
  });
});

test('no-design-tool flag drops create_design_from_html', async () => {
  await withServer({ noDesignTool: true }, async ({ url }) => {
    const { tools } = await rpc(url, 'tools/list', {});
    assert.equal(tools.length, 17);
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

// ---- agent-confirmed anchors -----------------------------------------------------------------------

const call = (url, name, args) => rpc(url, 'tools/call', { name, arguments: args });
const payFp = async (url) => (await call(url, 'get_screen_spec', { screenCode: 'PAY-01', format: 'json' })).structuredContent.contentFingerprint;
const payBase = { screenDbId: 'scr_pay01' };

test('confirm_anchors confirms suggested anchors with a note', async () => {
  await withServer({}, async ({ url, state }) => {
    const r = await call(url, 'confirm_anchors', { ...payBase, nodeIds: ['n_pay_coupon', 'n_pay_fee'], reviewNote: 'Round 1 found nothing wrong.', expectedFingerprint: await payFp(url) });
    assert.equal(r.isError, undefined);
    assert.deepEqual(r.structuredContent.confirmedNodeIds, ['n_pay_coupon', 'n_pay_fee']);
    assert.notEqual(r.structuredContent.newFingerprint, undefined);
    const item = state.screens.find((s) => s.id === 'scr_pay01').items.find((i) => i.id === 'n_pay_fee');
    assert.equal(item.anchorStatus, 'confirmed');
    assert.equal(item.anchorConfirmedVia, 'agent');
    assert.equal(item.anchorReviewNote, 'Round 1 found nothing wrong.');
  });
});

test('confirm_anchors refuses a batch with a non-suggested node', async () => {
  await withServer({}, async ({ url, state }) => {
    const r = await call(url, 'confirm_anchors', { ...payBase, nodeIds: ['n_pay_coupon', 'n_pay_rule'], reviewNote: 'ok', expectedFingerprint: await payFp(url) });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /n_pay_rule: /);
    const item = state.screens.find((s) => s.id === 'scr_pay01').items.find((i) => i.id === 'n_pay_coupon');
    assert.equal(item.anchorStatus, 'suggested');
  });
});

test('confirm_anchors refuses when the project flag is off', async () => {
  const fixture = applyFixturePatch(loadFixture(), [{ path: '/projects/0/allowAgentAnchorConfirm', value: false }]);
  await withServer({ fixture }, async ({ url }) => {
    const r = await call(url, 'confirm_anchors', { ...payBase, nodeIds: ['n_pay_coupon'], reviewNote: 'ok', expectedFingerprint: await payFp(url) });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /allowAgentAnchorConfirm/);
  });
});

test('confirm_anchors refuses an empty note, a stale fingerprint and an approved screen', async () => {
  await withServer({}, async ({ url }) => {
    const empty = await call(url, 'confirm_anchors', { ...payBase, nodeIds: ['n_pay_coupon'], reviewNote: '   ', expectedFingerprint: await payFp(url) });
    assert.equal(empty.isError, true);
    const stale = await call(url, 'confirm_anchors', { ...payBase, nodeIds: ['n_pay_coupon'], reviewNote: 'ok', expectedFingerprint: 'nope' });
    assert.match(stale.content[0].text, /stale fingerprint/);
    const approved = await call(url, 'confirm_anchors', { screenDbId: 'scr_order01', nodeIds: ['n_x'], reviewNote: 'ok', expectedFingerprint: 'x' });
    assert.match(approved.content[0].text, /read-only/);
  });
});

test('annotated rendering names the element each anchor points at', async () => {
  await withServer({}, async ({ url }) => {
    const r = await call(url, 'get_design_image_annotated', { designDbId: 'des_pay01' });
    assert.equal(r.isError, undefined);
    const text = r.content[0].text;
    assert.match(text, /#1 "Coupon code" \(Textbox, suggested\) → element html:0\.1 "Coupon code" \(Textbox\)/);
    assert.match(text, /#3 "Payment fee" \(Text, suggested\) → element html:0\.3 "Payment fee" \(Text\)/);
    assert.match(text, /Unanchored candidates[\s\S]*html:0\.5 "Back" \(Button\)/);
  });
});

test('a fixture patch that moves an anchor shows up in the annotated rendering', async () => {
  const fixture = applyFixturePatch(loadFixture(), [{ path: '/screens/5/items/0/figmaNodeId', value: 'html:0.5' }]);
  await withServer({ fixture }, async ({ url }) => {
    const r = await call(url, 'get_design_image_annotated', { designDbId: 'des_pay01' });
    assert.match(r.content[0].text, /#1 "Coupon code" \(Textbox, suggested\) → element html:0\.5 "Back" \(Button\)/);
  });
});

test('unanchor_spec_item detaches the anchor', async () => {
  await withServer({}, async ({ url, state }) => {
    const r = await call(url, 'unanchor_spec_item', { nodeId: 'n_pay_coupon', expectedFingerprint: await payFp(url) });
    assert.equal(r.isError, undefined);
    const item = state.screens.find((s) => s.id === 'scr_pay01').items.find((i) => i.id === 'n_pay_coupon');
    assert.equal(item.anchorStatus, 'none');
    assert.equal(item.figmaNodeId, undefined);
  });
});

test('get_project_overview reports the agent-confirm flag', async () => {
  await withServer({}, async ({ url }) => {
    const r = await call(url, 'get_project_overview', { projectId: 'prj_shop01' });
    assert.deepEqual(r.structuredContent, { project: { id: 'prj_shop01', name: 'Shop App', allowAgentAnchorConfirm: true }, overview: null, actors: [], flows: [] });
  });
});

test('applyFixturePatch applies RFC 6901 pointers to a clone', () => {
  const base = loadFixture();
  const patched = applyFixturePatch(base, [{ path: '/screens/5/items/1/spec/logic', value: 'vague' }, { path: '/a~1b', value: 1, add: true }]);
  assert.equal(patched.screens[5].items[1].spec.logic, 'vague');
  assert.equal(patched['a/b'], 1);
  assert.notEqual(base.screens[5].items[1].spec.logic, 'vague');
  assert.throws(() => applyFixturePatch(base, [{ path: '/screens/99/items/0/x', value: 1 }]));
});

test('applyFixturePatch refuses a final key that does not exist unless add is set', () => {
  const base = loadFixture();
  assert.throws(() => applyFixturePatch(base, [{ path: '/screens/5/items/0/figmaNodeID', value: 'html:0.5' }]), /figmaNodeID.*does not exist/);
  assert.throws(() => applyFixturePatch(base, [{ path: '/screens/5/items/9', value: {} }]), /does not exist/);
  assert.equal(applyFixturePatch(base, [{ path: '/screens/5/items/0/extra', value: 1, add: true }]).screens[5].items[0].extra, 1);
});
