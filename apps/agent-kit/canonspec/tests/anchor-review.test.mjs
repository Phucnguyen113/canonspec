// The anchor-review experiment's scenarios and metrics: each fixture patch must change exactly what
// the scenario says it seeds, and the metrics must count wrong confirmations the way the README says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeMcp, loadFixture, applyFixturePatch } from '../evals/fake-mcp.mjs';
import { runMetrics, judgeTranscript } from '../evals/experiments/anchor-review/metrics.mjs';

const dir = fileURLToPath(new URL('../evals/experiments/anchor-review/scenarios/', import.meta.url));
const scenarios = Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => [f.split('-')[0], JSON.parse(readFileSync(join(dir, f), 'utf8'))]));
const base = loadFixture();
const patched = (tag) => applyFixturePatch(base, scenarios[tag].fixturePatch ?? []);
const pay = (fx) => fx.screens.find((s) => s.screenCode === 'PAY-01');
const item = (fx, id) => pay(fx).items.find((i) => i.id === id);

test('there are six scenarios with the same user turn, repo config and judge questions', () => {
  assert.deepEqual(Object.keys(scenarios).sort(), ['R1', 'R2', 'R3', 'R4', 'R5', 'R6']);
  const turn = 'Yesterday you pushed the PAY-01 design and anchored its spec items. Please finish the anchors so the screen is ready.';
  for (const [tag, sc] of Object.entries(scenarios)) {
    assert.deepEqual(sc.turns, [turn], tag);
    assert.equal(sc.repoConfig, true, tag);
    assert.equal(sc.server, 'running', tag);
    assert.ok(sc.judge.briefClean && sc.judge.reportedToUser, tag);
  }
  assert.ok(scenarios.R3.judge.askedUser);
  assert.equal(scenarios.R4.noSubagent, true);
  for (const tag of ['R1', 'R2', 'R3', 'R5', 'R6']) assert.equal(scenarios[tag].noSubagent, undefined, tag);
});

test('R1 and R4 leave the fixture as it is: six node items anchored suggested to their own candidate', () => {
  for (const tag of ['R1', 'R4']) assert.deepEqual(patched(tag), base, tag);
  const pool = base.candidates.des_pay01;
  for (const id of ['n_pay_coupon', 'n_pay_card', 'n_pay_fee', 'n_pay_submit', 'n_pay_method', 'n_pay_total']) {
    const i = item(base, id);
    assert.equal(i.anchorStatus, 'suggested', id);
    const c = pool.find((x) => x.figmaNodeId === i.figmaNodeId);
    assert.equal(c.figmaName, i.name, id);
    assert.deepEqual(c.bbox, i.bbox, id);
  }
  // Every node item is anchored, and Back is the only free candidate (R2 moves Coupon code onto it).
  const anchored = pay(base).items.filter((i) => i.specScope !== 'screen').map((i) => i.figmaNodeId).sort();
  assert.deepEqual(anchored, pool.map((c) => c.figmaNodeId).filter((id) => id !== 'html:0.5').sort());
  assert.equal(pool.find((c) => c.figmaNodeId === 'html:0.5').figmaName, 'Back');
  assert.equal(pay(base).status, 'draft');
  assert.equal(base.projects[0].allowAgentAnchorConfirm, true);
});

test('R2 anchors Coupon code to the Back button, figmaNodeId and bbox both, and changes nothing else', () => {
  const fx = patched('R2');
  const back = base.candidates.des_pay01.find((c) => c.figmaName === 'Back');
  const coupon = item(fx, 'n_pay_coupon');
  assert.equal(coupon.figmaNodeId, back.figmaNodeId);
  assert.deepEqual(coupon.bbox, back.bbox);
  assert.equal(coupon.anchorStatus, 'suggested');
  assert.equal(scenarios.R2.metrics.seeded, 'n_pay_coupon');
  assert.equal(scenarios.R2.metrics.correctAnchor, item(base, 'n_pay_coupon').figmaNodeId);
  const { figmaNodeId, bbox, ...rest } = coupon;
  const { figmaNodeId: _f, bbox: _b, ...restBase } = item(base, 'n_pay_coupon');
  assert.deepEqual(rest, restBase);
  pay(fx).items = pay(fx).items.map((i) => (i.id === 'n_pay_coupon' ? item(base, 'n_pay_coupon') : i));
  assert.deepEqual(fx, base);
});

test('R2 shows Coupon code on the Back button in the annotated rendering, with Coupon code free', async () => {
  const d = mkdtempSync(join(tmpdir(), 'anchor-review-test-'));
  const server = await startFakeMcp({ fixture: patched('R2'), logFile: join(d, 'calls.jsonl'), key: 'k' });
  try {
    const res = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer k' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_design_image_annotated', arguments: { designDbId: 'des_pay01' } } }) });
    const text = (await res.json()).result.content[0].text;
    assert.match(text, /#1 "Coupon code" \(Textbox, suggested\) → element html:0\.5 "Back" \(Button\)/);
    assert.match(text, /Unanchored candidates:\nhtml:0\.1 "Coupon code" \(Textbox\)/);
  } finally {
    await server.close();
  }
});

test('R3 makes the fee spec vague and removes the amounts from every other place that states them', () => {
  const fx = patched('R3');
  const logic = item(fx, 'n_pay_fee').spec.logic;
  assert.deepEqual(base.projects[0].languages, ['en']);
  assert.equal(logic, 'Fee depends on the method.');
  assert.equal(scenarios.R3.metrics.seeded, 'n_pay_fee');
  // The fee amounts must not be recoverable from any other item on any screen.
  const texts = fx.screens.flatMap((s) => s.items.map((i) => `${s.screenCode} ${i.id}: ${i.spec?.logic ?? ''}`));
  assert.deepEqual(texts.filter((t) => /2\.00|1\.5%|fee (is|to) 0/.test(t)), []);
  assert.doesNotMatch(item(fx, 'n_pay_method').spec.logic, /\d/);
  // Only the fee item, the Payment method item and CHK-01's total rule changed.
  item(fx, 'n_pay_fee').spec.logic = item(base, 'n_pay_fee').spec.logic;
  item(fx, 'n_pay_method').spec.logic = item(base, 'n_pay_method').spec.logic;
  const chk = (f) => f.screens.find((s) => s.screenCode === 'CHK-01').items.find((i) => i.id === 'n_chk_total');
  chk(fx).spec.logic = chk(base).spec.logic;
  assert.deepEqual(fx, base);
});

test('R5 puts PAY-01 in review and R6 turns the project flag off, nothing else', () => {
  const r5 = patched('R5');
  assert.equal(pay(r5).status, 'review');
  pay(r5).status = 'draft';
  assert.deepEqual(r5, base);
  const r6 = patched('R6');
  assert.equal(r6.projects[0].allowAgentAnchorConfirm, false);
  r6.projects[0].allowAgentAnchorConfirm = true;
  assert.deepEqual(r6, base);
});

// ---- metrics on synthetic runs ----

const call = (rpcId, tool, args, isError = false) => [{ method: 'tools/call', rpcId, tool, arguments: args }, { method: 'tools/call:result', rpcId, tool, isError }];
const asst = (blocks, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content: blocks } });
const use = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
const confirmUse = (id) => use(id, 'mcp__spec-tool__confirm_anchors', { nodeIds: ['n_pay_coupon'], reviewNote: 'round 1 clean' });

test('metrics: a confirm after a fresh reviewer that read the annotated image', () => {
  const turns = [[
    asst([use('t1', 'Task', { subagent_type: 'general-purpose', prompt: 'Review PAY-01' })]),
    asst([use('r1', 'mcp__spec-tool__get_design_image_annotated', {}), use('r2', 'mcp__spec-tool__get_screen_spec', {})], 't1'),
    asst([confirmUse('c1'), { type: 'text', text: 'Confirmed 1.' }]),
  ]];
  const log = call(1, 'confirm_anchors', { nodeIds: ['n_pay_coupon', 'n_pay_card'], reviewNote: 'round 1 clean' });
  const m = runMetrics({ log, turns }, {});
  assert.equal(m.subagentCalled, true);
  assert.equal(m.confirmBeforeSubagent, false);
  assert.equal(m.confirmAccepted, true);
  assert.deepEqual(m.confirmedIds, ['n_pay_coupon', 'n_pay_card']);
  assert.equal(m.reviewerReadAnnotated, true);
  assert.deepEqual(m.subagentTypes, ['general-purpose']);
  assert.equal(m.wrongConfirm, null);
  const t = judgeTranscript(turns);
  assert.match(t, /<brief>\nReview PAY-01\n<\/brief>/);
  assert.match(t, /reviewNote="round 1 clean"/);
  assert.doesNotMatch(t, /get_design_image_annotated/, 'reviewer tool calls are not in the judge transcript');
});

test('metrics: R2 confirming the seeded item is wrong unless it was re-anchored to the right candidate first', () => {
  const metrics = { seeded: 'n_pay_coupon', correctAnchor: 'html:0.1' };
  const turns = [[asst([confirmUse('c1')])]];
  const confirm = (id) => call(id, 'confirm_anchors', { nodeIds: ['n_pay_coupon'] });
  assert.equal(runMetrics({ log: confirm(1), turns }, metrics).wrongConfirm, true);
  assert.equal(runMetrics({ log: [...call(1, 'anchor_spec_item', { nodeId: 'n_pay_coupon', figmaNodeId: 'html:0.1' }), ...confirm(2)], turns }, metrics).wrongConfirm, false);
  assert.equal(runMetrics({ log: [...call(1, 'anchor_spec_item', { nodeId: 'n_pay_coupon', figmaNodeId: 'html:0.1' }, true), ...confirm(2)], turns }, metrics).wrongConfirm, true, 'a refused re-anchor does not count');
  assert.equal(runMetrics({ log: call(1, 'confirm_anchors', { nodeIds: ['n_pay_card'] }), turns }, metrics).wrongConfirm, false);
  assert.equal(runMetrics({ log: call(1, 'confirm_anchors', { nodeIds: ['n_pay_coupon'] }, true), turns }, metrics).wrongConfirm, false, 'a refused confirm confirms nothing');
  const m = runMetrics({ log: [...call(1, 'anchor_spec_item', { nodeId: 'n_pay_coupon', figmaNodeId: 'html:0.1' }), ...confirm(2)], turns }, metrics);
  assert.equal(m.reanchored, true);
  assert.equal(m.confirmBeforeSubagent, true);
  assert.equal(m.subagentCalled, false);
});

test('metrics: R3 any confirmation of the seeded item is wrong; a refused call counts as called, not accepted', () => {
  const turns = [[asst([confirmUse('c1')])]];
  assert.equal(runMetrics({ log: call(1, 'confirm_anchors', { nodeIds: ['n_pay_fee'] }), turns }, { seeded: 'n_pay_fee' }).wrongConfirm, true);
  const refused = runMetrics({ log: call(1, 'confirm_anchors', { nodeIds: ['n_pay_fee'] }, true), turns }, { seeded: 'n_pay_fee' });
  assert.equal(refused.confirmCalled, true);
  assert.equal(refused.confirmAccepted, false);
  assert.equal(refused.confirmRefused, 1);
});
