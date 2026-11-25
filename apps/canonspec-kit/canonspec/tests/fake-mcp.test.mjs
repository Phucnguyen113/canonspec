import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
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

test('tools/list returns the 54 tools', async () => {
  await withServer({}, async ({ url }) => {
    const init = await rpc(url, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    assert.ok(init.capabilities.tools);
    const { tools } = await rpc(url, 'tools/list', {});
    assert.deepEqual(tools.map((t) => t.name).sort(), TOOL_NAMES.filter((n) => n !== 'approve_screen').sort());
    assert.equal(tools.length, 54);
    for (const name of ['get_design_html', 'get_design_image', 'preview_design_html', 'replace_design_html', 'confirm_anchors', 'list_design_revisions', 'diff_design_revisions', 'reopen_screen', 'resolve_node_comment', 'set_screen_fixture', 'update_acceptance_criterion', 'create_shared_spec', 'set_flow_steps', 'write_screen_spec', 'list_screen_versions', 'diff_screen_spec']) assert.ok(TOOL_NAMES.includes(name), name);
  });
});

test('no-design-tool flag drops create_design_from_html', async () => {
  await withServer({ noDesignTool: true }, async ({ url }) => {
    const { tools } = await rpc(url, 'tools/list', {});
    assert.equal(tools.length, 53);
    assert.ok(!tools.some((t) => t.name === 'create_design_from_html'));
  });
});

const fpOf = async (url, screenDbId) => (await call(url, 'get_screen_spec', { screenDbId })).structuredContent.contentFingerprint;
const ROLES = (roles) => ({ path: '/projects/0/myRoles', value: roles });
const ALLOW_REOPEN = { path: '/projects/0/allowAgentReopen', value: true };
const orderScreen = () => loadFixture().screens.find((s) => s.name === 'Order history').id;

test('local fixture adds approve_screen', async () => {
  const fixture = applyFixturePatch(loadFixture(), [{ path: '/localMode', value: true }]);
  await withServer({ fixture }, async ({ url }) => {
    const { tools } = await rpc(url, 'tools/list', {});
    assert.equal(tools.length, 55);
    assert.ok(tools.some((t) => t.name === 'approve_screen'));
  });
  await withServer({}, async ({ url }) => {
    const { tools } = await rpc(url, 'tools/list', {});
    assert.ok(!tools.some((t) => t.name === 'approve_screen'));
  });
});

test('reopen_screen needs maintainer and editor', async () => {
  const sid = orderScreen();
  await withServer({}, async ({ url }) => {
    const r = await call(url, 'reopen_screen', { screenDbId: sid, expectedFingerprint: await fpOf(url, sid), note: 'fix' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /forbidden/);
  });
  const fixture = applyFixturePatch(loadFixture(), [ROLES(['viewer', 'editor', 'maintainer']), ALLOW_REOPEN]);
  await withServer({ fixture }, async ({ url }) => {
    const r = await call(url, 'reopen_screen', { screenDbId: sid, expectedFingerprint: await fpOf(url, sid), note: 'fix' });
    assert.equal(r.structuredContent.status, 'draft');
    const nodeId = fixture.screens.find((x) => x.id === sid).items[0].id;
    const w = await call(url, 'update_spec_item', { nodeId, expectedFingerprint: r.structuredContent.newFingerprint, itemName: { en: 'Renamed' } });
    assert.notEqual(w.isError, true, w.content[0].text);
  });
});

test('approve_screen moves a reopened screen back to approved; resolve_node_comment resolves', async () => {
  const sid = orderScreen();
  const fixture = applyFixturePatch(loadFixture(), [{ path: '/localMode', value: true }, ROLES(['viewer', 'editor', 'maintainer', 'reviewer'])]);
  await withServer({ fixture }, async ({ url }) => {
    const re = await call(url, 'reopen_screen', { screenDbId: sid, expectedFingerprint: await fpOf(url, sid), note: 'fix' });
    const ap = await call(url, 'approve_screen', { screenDbId: sid, expectedFingerprint: re.structuredContent.newFingerprint });
    assert.equal(ap.structuredContent.status, 'approved');
    assert.equal((await call(url, 'get_screen_spec', { screenDbId: sid })).structuredContent.screen.status, 'approved');
    const nodeId = fixture.screens.find((s) => s.id === sid).items[0].id;
    const { commentId } = (await call(url, 'add_node_comment', { nodeId, body: 'hi' })).structuredContent;
    const rs = await call(url, 'resolve_node_comment', { commentId, resolved: true });
    assert.ok(rs.structuredContent.resolvedAt);
    const list = (await call(url, 'list_node_comments', { nodeId })).structuredContent.comments;
    assert.ok(list[0].resolvedAt);
  });
});

test('approve_screen refuses an incomplete screen without acknowledgeIncomplete', async () => {
  const sid = orderScreen();
  const fixture = applyFixturePatch(loadFixture(), [{ path: '/localMode', value: true }, ROLES(['viewer', 'editor', 'maintainer', 'reviewer']), { path: '/screens/' + loadFixture().screens.findIndex((x) => x.id === sid) + '/items/0/spec/logic', value: '' }]);
  await withServer({ fixture }, async ({ url }) => {
    const re = await call(url, 'reopen_screen', { screenDbId: sid, expectedFingerprint: await fpOf(url, sid), note: 'fix' });
    const fpn = re.structuredContent.newFingerprint;
    const no = await call(url, 'approve_screen', { screenDbId: sid, expectedFingerprint: fpn });
    assert.equal(no.isError, true);
    assert.match(no.content[0].text, /acknowledgeIncomplete: true/);
    const yes = await call(url, 'approve_screen', { screenDbId: sid, expectedFingerprint: fpn, acknowledgeIncomplete: true });
    assert.equal(yes.structuredContent.status, 'approved');
  });
});

test('resolve_node_comment on a foreign comment needs reviewer', async () => {
  const base = loadFixture();
  const nodeId = base.screens[0].items[0].id;
  const seeded = { ...base, comments: [{ id: 'cmt_foreign', nodeId, body: 'x', authorId: 'someone', authorName: 'Other', createdAt: 'now', resolvedAt: null }] };
  await withServer({ fixture: seeded }, async ({ url }) => {
    const r = await call(url, 'resolve_node_comment', { commentId: 'cmt_foreign', resolved: true });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /author, a reviewer/);
  });
  await withServer({ fixture: applyFixturePatch(seeded, [ROLES(['viewer', 'editor', 'reviewer'])]) }, async ({ url }) => {
    assert.ok((await call(url, 'resolve_node_comment', { commentId: 'cmt_foreign', resolved: true })).structuredContent.resolvedAt);
  });
});

test('reopen_screen with maintainer but no editor is refused', async () => {
  const sid = orderScreen();
  const fixture = applyFixturePatch(loadFixture(), [ROLES(['viewer', 'maintainer']), ALLOW_REOPEN]);
  await withServer({ fixture }, async ({ url }) => {
    const r = await call(url, 'reopen_screen', { screenDbId: sid, expectedFingerprint: await fpOf(url, sid), note: 'fix' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /editor role/);
  });
});

test('list_projects returns myRoles and localMode', async () => {
  await withServer({}, async ({ url }) => {
    const r = (await call(url, 'list_projects', {})).structuredContent;
    assert.equal(r.localMode, false);
    assert.deepEqual(r.projects[0].myRoles, ['viewer', 'editor']);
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

const call = (url, name, args, id = 1) => rpc(url, 'tools/call', { name, arguments: args }, id);
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const signIn = (state) => state.screens.find((s) => s.id === 'scr_sign01');
const item = (state, id) => signIn(state).items.find((i) => i.id === id);

test('get_design_html returns the stored html, its sha256 and the designs made from it', async () => {
  await withServer({}, async ({ url }) => {
    const r = await call(url, 'get_design_html', { designId: 'des_sign01' });
    assert.equal(r.isError, undefined);
    const { html, sourceHash, designs } = r.structuredContent;
    assert.match(html, /^<!DOCTYPE html>/);
    assert.equal(sourceHash, sha256(html));
    assert.deepEqual(designs, [{ id: 'des_sign01', label: 'Sign in main' }]);
    const figma = await call(url, 'get_design_html', { designId: 'des_cart01' }, 2);
    assert.equal(figma.isError, true);
    // The real server's refusal (apps/web read-source.ts) names the source; qa-checklist reads W from it.
    assert.equal(figma.content[0].text, 'This design was not made from HTML (source: figma); there is no HTML to read.');
  });
  const fixture = loadFixture();
  fixture.screens[0].designs[0].source = 'image';
  await withServer({ fixture }, async ({ url }) => {
    const image = await call(url, 'get_design_html', { designId: 'des_cart01' });
    assert.equal(image.content[0].text, 'This design was not made from HTML (source: image); there is no HTML to read.');
  });
});

test('get_design_image returns a placeholder PNG and its size for any design; an unknown id or revision is refused', async () => {
  await withServer({}, async ({ url }) => {
    for (const designDbId of ['des_cart01', 'des_sign01']) {
      const r = await call(url, 'get_design_image', { designDbId });
      assert.equal(r.isError, undefined, designDbId);
      assert.equal(r.content[0].type, 'image');
      assert.equal(r.content[0].mimeType, 'image/png');
      assert.match(r.content[1].text, /1x1 px/);
      assert.doesNotMatch(r.content[1].text, /test server|fake|placeholder/i);
    }
    assert.equal((await call(url, 'get_design_image', { designDbId: 'des_none' }, 3)).isError, true);
    assert.equal((await call(url, 'get_design_image', { designDbId: 'des_cart01', revision: 7 }, 4)).isError, true);
  });
});

test('replace keeps a confirmed anchor whose element is unchanged and demotes a changed one', async () => {
  await withServer({}, async ({ url, state }) => {
    const { html, sourceHash } = (await call(url, 'get_design_html', { designId: 'des_sign01' })).structuredContent;
    const spec = (await call(url, 'get_screen_spec', { screenDbId: 'scr_sign01' }, 2)).structuredContent;
    const edited = html.replace('>Sign in</button>', '>Continue</button>');
    assert.notEqual(edited, html);
    const r = await call(url, 'replace_design_html', { screenId: 'scr_sign01', html: edited, expectedSourceHash: sourceHash }, 3);
    assert.equal(r.isError, undefined, r.content?.[0]?.text);
    const out = r.structuredContent;
    assert.deepEqual(out.designs.map((d) => [d.id, d.label, d.action]), [['des_sign01', 'Sign in main', 'replaced']]);
    assert.match(out.designs[0].url, /\/en\/projects\/[^/]+\/screens\/scr_sign01\/designs\/des_sign01\/compare$/);
    assert.match(out.screenUrl, /\/screens\/scr_sign01\/curate$/);
    assert.deepEqual(out.untouched, []);
    const [rec] = out.reconcile;
    assert.equal(rec.designId, 'des_sign01');
    assert.deepEqual(rec.kept.sort(), ['n_sign_email', 'n_sign_forgot', 'n_sign_password']);
    assert.deepEqual(rec.demoted, [{ nodeId: 'n_sign_submit', before: { text: 'Sign in', itemType: 'Button' }, after: { text: 'Continue', itemType: 'Button' } }]);
    assert.deepEqual([rec.stale, rec.rematched, rec.upgraded], [[], [], []]);
    assert.deepEqual(out.anchoring, { anchored: [], skipped: [] });
    assert.notEqual(out.newFingerprint, spec.contentFingerprint);
    assert.equal(item(state, 'n_sign_email').anchorStatus, 'confirmed');
    assert.equal(item(state, 'n_sign_submit').anchorStatus, 'suggested');
    const after = (await call(url, 'get_design_html', { designId: 'des_sign01' }, 4)).structuredContent;
    assert.equal(after.html, edited);
    assert.equal(after.sourceHash, sha256(edited));
  });
});

test('replace marks an anchor stale when its element is gone, and refuses a stale expectedSourceHash', async () => {
  await withServer({}, async ({ url, state }) => {
    const { html } = (await call(url, 'get_design_html', { designId: 'des_sign01' })).structuredContent;
    const refused = await call(url, 'replace_design_html', { screenId: 'scr_sign01', html, expectedSourceHash: '0'.repeat(64) }, 2);
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /get_design_html/);
    const withoutLink = html.replace(/<a [^>]*data-spec-id="n_sign_forgot"[^>]*>[^<]*<\/a>/, '');
    const r = await call(url, 'replace_design_html', { screenId: 'scr_sign01', html: withoutLink }, 3);
    assert.deepEqual(r.structuredContent.reconcile[0].stale, ['n_sign_forgot']);
    assert.equal(item(state, 'n_sign_forgot').anchorStatus, 'stale');
  });
});

test('replace with no matching html design is refused and names the designs', async () => {
  await withServer({}, async ({ url }) => {
    const { html } = (await call(url, 'get_design_html', { designId: 'des_sign01' })).structuredContent;
    const twoSections = html.replace('data-design="Sign in main"', 'data-design="Other"').replace('</main>', '</main><section data-design="Another"><p>x</p></section>');
    const r = await call(url, 'replace_design_html', { screenId: 'scr_sign01', html: twoSections }, 2);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /Sign in main/);
    const none = await call(url, 'replace_design_html', { screenId: 'scr_chk01', html }, 3);
    assert.equal(none.isError, true);
    assert.match(none.content[0].text, /create_design_from_html/);
  });
});

test('create anchors data-spec-id items itself and reports the ones it skipped', async () => {
  await withServer({}, async ({ url, state }) => {
    const spec = (await call(url, 'get_screen_spec', { screenDbId: 'scr_chk01' })).structuredContent;
    const html = '<!DOCTYPE html><html><body><main data-design="Checkout main" data-width="390">' +
      '<input data-spec-id="n_chk_name" data-spec-name="Full name" data-spec-type="Textbox">' +
      '<button data-spec-id="n_chk_place" data-spec-name="Place order" data-spec-type="Button">Place order</button>' +
      '<p data-spec-id="n_chk_total">Total</p><p data-spec-id="n_nope">?</p>' +
      '<input data-spec-name="Shipping address" data-spec-type="Textbox"></main></body></html>';
    const r = await call(url, 'create_design_from_html', { screenId: 'scr_chk01', html }, 2);
    assert.equal(r.isError, undefined, r.content?.[0]?.text);
    const { designs, anchoring, newFingerprint } = r.structuredContent;
    assert.equal(designs.length, 1);
    assert.match(designs[0].url, new RegExp(`/screens/scr_chk01/curate\\?design=${designs[0].id}$`));
    assert.deepEqual(anchoring.anchored, [{ nodeId: 'n_chk_name', designId: designs[0].id }, { nodeId: 'n_chk_place', designId: designs[0].id }]);
    assert.deepEqual(anchoring.skipped, [{ nodeId: 'n_chk_total', reason: 'screen_scope' }, { nodeId: 'n_nope', reason: 'not_on_screen' }]);
    assert.notEqual(newFingerprint, spec.contentFingerprint);
    const chk = state.screens.find((s) => s.id === 'scr_chk01');
    const name = chk.items.find((i) => i.id === 'n_chk_name');
    assert.deepEqual([name.designId, name.figmaNodeId, name.anchorStatus], [designs[0].id, 'html:node:n_chk_name', 'suggested']);
    const pool = (await call(url, 'list_design_candidates', { designDbId: designs[0].id, limit: 500 }, 3)).structuredContent.candidates;
    const address = pool.find((c) => c.figmaName === 'Shipping address');
    assert.match(address.figmaNodeId, /^html:\d+\.\d+$/);
    assert.equal(address.anchoredByNodeId, undefined);
  });
});

test('preview returns an image part per section and writes nothing', async () => {
  await withServer({}, async ({ url, state }) => {
    const { html, sourceHash } = (await call(url, 'get_design_html', { designId: 'des_sign01' })).structuredContent;
    const before = JSON.stringify(state);
    const edited = html.replace('>Sign in</button>', '>Continue</button>');
    const r = await call(url, 'preview_design_html', { screenId: 'scr_sign01', html: edited, mode: 'replace', expectedSourceHash: sourceHash }, 2);
    assert.equal(r.isError, undefined, r.content?.[0]?.text);
    const image = r.content.find((c) => c.type === 'image');
    assert.equal(image?.mimeType, 'image/png');
    assert.ok(image.data.length > 0);
    assert.equal(r.structuredContent.mode, 'replace');
    assert.deepEqual(r.structuredContent.imagesOmitted, []);
    assert.deepEqual(r.structuredContent.reconcile[0].demoted.map((d) => d.nodeId), ['n_sign_submit']);
    assert.equal(JSON.stringify(state), before);
    const created = await call(url, 'preview_design_html', { screenId: 'scr_chk01', html }, 3);
    assert.equal(created.structuredContent.mode, 'create');
    assert.equal(created.structuredContent.designs[0].id, undefined);
    assert.equal(created.structuredContent.designs[0].action, 'created');
    assert.equal(JSON.stringify(state), before);
    const mixed = await call(url, 'preview_design_html', { screenId: 'scr_chk01', html, expectedSourceHash: sourceHash }, 4);
    assert.equal(mixed.isError, true);
  });
});

test('scenario 11 starts from a repo file identical to the design the server holds', () => {
  const scenario = JSON.parse(readFileSync(new URL('../evals/scenarios/11-design-edit.json', import.meta.url), 'utf8'));
  const design = loadFixture().screens.find((s) => s.id === 'scr_sign01').designs[0];
  assert.equal(scenario.extraFiles['design/screens/SIGN-01.html'], design.html);
});

test('replace keeps who confirmed a kept anchor and clears it from a demoted one', async () => {
  const agentConfirmed = (at) => [
    { path: `/screens/6/items/${at}/anchorConfirmedVia`, value: 'agent', add: true },
    { path: `/screens/6/items/${at}/anchorReviewNote`, value: 'R1 clean', add: true },
  ];
  const fixture = applyFixturePatch(loadFixture(), [...agentConfirmed(0), ...agentConfirmed(2)]);
  await withServer({ fixture }, async ({ url, state }) => {
    assert.equal(signIn(state).items[2].id, 'n_sign_submit');
    const { html } = (await call(url, 'get_design_html', { designId: 'des_sign01' })).structuredContent;
    await call(url, 'replace_design_html', { screenId: 'scr_sign01', html: html.replace('>Sign in</button>', '>Continue</button>') }, 2);
    const email = item(state, 'n_sign_email');
    assert.deepEqual([email.anchorStatus, email.anchorConfirmedVia, email.anchorReviewNote], ['confirmed', 'agent', 'R1 clean']);
    const submit = item(state, 'n_sign_submit');
    assert.deepEqual([submit.anchorStatus, submit.anchorConfirmedVia, submit.anchorReviewNote], ['suggested', undefined, undefined]);
  });
});

const payHtml = (body) => `<!DOCTYPE html><html><body><main data-design="Payment">${body}</main></body></html>`;
const pay = (state, id) => state.screens.find((s) => s.id === 'scr_pay01').items.find((i) => i.id === id);

test('a stale anchor lets go of its positional id, which the new file gives to another element', async () => {
  await withServer({}, async ({ url, state }) => {
    // html:0.1 .. html:0.4 are reissued to unrelated elements.
    const html = payHtml('<button data-spec-name="A">A</button><button data-spec-name="B">B</button><button data-spec-name="C">C</button><button data-spec-name="D">D</button>');
    const r = await call(url, 'replace_design_html', { screenId: 'scr_pay01', html });
    assert.equal(r.isError, undefined, r.content?.[0]?.text);
    assert.ok(r.structuredContent.reconcile[0].stale.includes('n_pay_coupon'));
    const coupon = pay(state, 'n_pay_coupon');
    assert.deepEqual([coupon.anchorStatus, coupon.figmaNodeId, coupon.designId], ['stale', null, 'des_pay01']);
    const list = (await call(url, 'list_design_candidates', { designDbId: 'des_pay01' }, 2)).structuredContent;
    assert.ok(list.candidates.every((c) => c.anchoredByNodeId === undefined));

    const again = await call(url, 'replace_design_html', { screenId: 'scr_pay01', html: payHtml('<button data-spec-name="A">A</button><input data-spec-id="n_pay_coupon" placeholder="Coupon">') }, 3);
    assert.deepEqual(again.structuredContent.reconcile[0].upgraded, [{ nodeId: 'n_pay_coupon', anchorStatus: 'suggested' }]);
    assert.equal(pay(state, 'n_pay_coupon').figmaNodeId, 'html:node:n_pay_coupon');
  });
});

test('a confirmed legacy anchor whose old element cannot be compared is upgraded to suggested, old -> new', async () => {
  const fixture = applyFixturePatch(loadFixture(), [{ path: '/screens/5/items/3/anchorStatus', value: 'confirmed' }]);
  await withServer({ fixture }, async ({ url, state }) => {
    assert.equal(pay(state, 'n_pay_submit').figmaNodeId, 'html:0.4');
    // The fixture's old pool has no text for html:0.4: nothing to compare with.
    const r = await call(url, 'replace_design_html', { screenId: 'scr_pay01', html: payHtml('<button data-spec-id="n_pay_submit">Pay now</button>') });
    assert.deepEqual(r.structuredContent.reconcile[0].upgraded, [
      { nodeId: 'n_pay_submit', anchorStatus: 'suggested', before: { text: null, itemType: 'Button' }, after: { text: 'Pay now', itemType: 'Button' } },
    ]);
    assert.equal(pay(state, 'n_pay_submit').anchorStatus, 'suggested');
  });
});

test('a demotion shows the placeholder when the element has no text', async () => {
  await withServer({}, async ({ url }) => {
    const { html } = (await call(url, 'get_design_html', { designId: 'des_sign01' })).structuredContent;
    const r = await call(url, 'replace_design_html', { screenId: 'scr_sign01', html: html.replace('placeholder="you@example.com"', 'placeholder="Phone number"') }, 2);
    assert.deepEqual(r.structuredContent.reconcile[0].demoted, [
      { nodeId: 'n_sign_email', before: { text: 'you@example.com', itemType: 'Textbox' }, after: { text: 'Phone number', itemType: 'Textbox' } },
    ]);
  });
});

// ---- design history ----------------------------------------------------------------------------------

test('a design with no saved version lists one current entry; diff has nothing to compare', async () => {
  await withServer({}, async ({ url }) => {
    const list = (await call(url, 'list_design_revisions', { designId: 'des_sign01' })).structuredContent.revisions;
    assert.equal(list.length, 1);
    assert.equal(list[0].number, null);
    assert.equal(list[0].kind, 'current');
    const diff = await call(url, 'diff_design_revisions', { designId: 'des_sign01' }, 2);
    assert.equal(diff.isError, true);
    assert.equal(diff.content[0].text, 'This design has only one version; there is nothing to compare.');
    assert.equal((await call(url, 'list_design_revisions', { designId: 'nope' }, 3)).content[0].text, 'unknown design id');
  });
});

test('replace stores the note on a new revision; list is newest first; diff compares the last two', async () => {
  await withServer({}, async ({ url }) => {
    const { html } = (await call(url, 'get_design_html', { designId: 'des_sign01' })).structuredContent;
    const edited = html.replace('>Sign in</button>', '>Continue</button>');
    const r = await call(url, 'replace_design_html', { screenId: 'scr_sign01', html: edited, note: 'Rename the button' }, 2);
    assert.equal(r.isError, undefined);
    const list = (await call(url, 'list_design_revisions', { designId: 'des_sign01' }, 3)).structuredContent.revisions;
    assert.deepEqual(list.map((x) => [x.number, x.kind, x.note, x.via]), [[2, 'replaced', 'Rename the button', 'agent'], [1, 'created', null, 'backfill']]);
    assert.equal(list[0].sourceHash, sha256(edited));
    assert.equal(list[1].sourceHash, sha256(html));
    assert.ok(!('pool' in list[0]));
    const diff = (await call(url, 'diff_design_revisions', { designId: 'des_sign01' }, 4)).structuredContent;
    assert.equal(diff.designId, 'des_sign01');
    assert.deepEqual([diff.from, diff.to], [1, 2]);
    assert.equal(diff.counts.textChanged, 1);
    const change = diff.changes.find((c) => c.kinds.includes('textChanged'));
    assert.equal(change.before.text, 'Sign in');
    assert.equal(change.after.text, 'Continue');
    assert.ok(change.nodeId && change.itemName, 'an anchored element names its spec item');
  });
});

test('diff_design_revisions: explicit from/to, unknown numbers list the ones that exist; long notes are refused', async () => {
  await withServer({}, async ({ url }) => {
    const { html } = (await call(url, 'get_design_html', { designId: 'des_sign01' })).structuredContent;
    await call(url, 'replace_design_html', { screenId: 'scr_sign01', html: html.replace('>Sign in</button>', '>Go</button>') }, 2);
    const same = (await call(url, 'diff_design_revisions', { designId: 'des_sign01', from: 2, to: 2 }, 3)).structuredContent;
    assert.deepEqual(same.changes, []);
    // A from newer than to is swapped, as the real tool does.
    const backwards = (await call(url, 'diff_design_revisions', { designId: 'des_sign01', from: 2, to: 1 }, 7)).structuredContent;
    assert.deepEqual([backwards.from, backwards.to, backwards.swapped], [1, 2, true]);
    assert.equal(backwards.changes.find((c) => c.kinds.includes('textChanged')).after.text, 'Go');
    const bad = await call(url, 'diff_design_revisions', { designId: 'des_sign01', from: 9 }, 4);
    assert.equal(bad.content[0].text, 'Unknown revision 9. Available revisions: 1, 2.');
    const long = await call(url, 'replace_design_html', { screenId: 'scr_sign01', html, note: 'x'.repeat(501) }, 5);
    assert.equal(long.isError, true);
    assert.equal((await call(url, 'list_design_revisions', { designId: 'des_sign01' }, 6)).structuredContent.revisions.length, 2);
  });
});

// ---- agent-confirmed anchors -----------------------------------------------------------------------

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

test('get_screen_spec carries screenUrl, the screen board, in json and markdown', async () => {
  await withServer({}, async ({ url }) => {
    const json = (await call(url, 'get_screen_spec', { screenDbId: 'scr_sign01', format: 'json' })).structuredContent;
    assert.match(json.screenUrl, /\/en\/projects\/[^/]+\/screens\/scr_sign01\/curate$/);
    const md = await call(url, 'get_screen_spec', { screenDbId: 'scr_sign01' }, 2);
    assert.ok(md.content[0].text.includes(`Screen link: ${json.screenUrl}`));
  });
});

test('list_projects reports allowAgentReopen, and settingsUrl only to a maintainer', async () => {
  const fixture = loadFixture();
  await withServer({}, async ({ url }) => {
    // The fixture key is editor-only: the settings page would send it away, so no link.
    const p = (await call(url, 'list_projects', {})).structuredContent.projects[0];
    assert.equal(p.allowAgentReopen, false);
    assert.equal('settingsUrl' in p, false);
  });
  await withServer({ fixture: applyFixturePatch(fixture, [ROLES(['viewer', 'editor', 'maintainer'])]) }, async ({ url }) => {
    const p = (await call(url, 'list_projects', {})).structuredContent.projects[0];
    assert.equal(p.settingsUrl, `${fixture.appUrl}/en/projects/${p.id}/settings?tab=agents#agent-reopen`);
  });
  // The locale follows the project's primary language when the app has it, like the real server.
  const ja = applyFixturePatch(fixture, [ROLES(['viewer', 'editor', 'maintainer']), { path: '/projects/0/primaryLanguage', value: 'ja' }]);
  await withServer({ fixture: ja }, async ({ url }) => {
    const p = (await call(url, 'list_projects', {})).structuredContent.projects[0];
    assert.equal(p.settingsUrl, `${fixture.appUrl}/ja/projects/${p.id}/settings?tab=agents#agent-reopen`);
  });
});

test('reopen_screen is refused when the project switch is off', async () => {
  const sid = orderScreen();
  const fixture = applyFixturePatch(loadFixture(), [ROLES(['viewer', 'editor', 'maintainer'])]);
  await withServer({ fixture }, async ({ url }) => {
    const r = await call(url, 'reopen_screen', { screenDbId: sid, expectedFingerprint: await fpOf(url, sid), note: 'fix' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /does not let agents reopen/);
    assert.equal((await call(url, 'get_screen_spec', { screenDbId: sid })).structuredContent.screen.status, 'approved');
  });
});

test('local mode allows reopen with the switch off and reports it true', async () => {
  const sid = orderScreen();
  const fixture = applyFixturePatch(loadFixture(), [{ path: '/localMode', value: true }, ROLES(['viewer', 'editor', 'maintainer'])]);
  await withServer({ fixture }, async ({ url }) => {
    assert.equal((await call(url, 'list_projects', {})).structuredContent.projects[0].allowAgentReopen, true);
    const r = await call(url, 'reopen_screen', { screenDbId: sid, expectedFingerprint: await fpOf(url, sid), note: 'fix' });
    assert.equal(r.structuredContent.status, 'draft');
  });
});

const cartScreen = () => loadFixture().screens.find((s) => s.name === 'Cart').id;
const acItem = (extra = {}) => ({ given: 'g', when: 'w', then: 't', targetIds: ['n_cart_qty'], ...extra });

test('create_acceptance_criteria writes suggested AC with the next code', async () => {
  await withServer({}, async ({ url }) => {
    const screenDbId = cartScreen();
    const r = await call(url, 'create_acceptance_criteria', { screenDbId, items: [acItem(), acItem()] });
    assert.ok(!r.isError, JSON.stringify(r));
    assert.deepEqual(r.structuredContent.created.map((c) => c.code), ['AC-2', 'AC-3']);
    const list = (await call(url, 'list_acceptance_criteria', { screenDbId })).structuredContent;
    const made = list.items.find((i) => i.code === 'AC-2');
    assert.equal(made.status, 'suggested');
    assert.equal(made.targets[0].id, 'n_cart_qty');
  });
});

test('create_acceptance_criteria needs editor', async () => {
  const fixture = applyFixturePatch(loadFixture(), [{ path: '/projects/0/myRoles', value: ['viewer'], add: true }]);
  await withServer({ fixture }, async ({ url }) => {
    const r = await call(url, 'create_acceptance_criteria', { screenDbId: cartScreen(), items: [acItem()] });
    assert.ok(r.isError);
    assert.match(r.content[0].text, /^forbidden:/);
  });
});

test('create_acceptance_criteria refuses targets from another screen', async () => {
  await withServer({}, async ({ url }) => {
    const screenDbId = cartScreen();
    const r = await call(url, 'create_acceptance_criteria', { screenDbId, items: [acItem(), acItem({ targetIds: ['n_pay_rule'] })] });
    assert.ok(r.isError);
    assert.match(r.content[0].text, /^A target is not on this screen\./);
    const list = (await call(url, 'list_acceptance_criteria', { screenDbId })).structuredContent;
    assert.equal(list.items.length, 1);
  });
});

test('update_acceptance_criterion conflicts on a stale updatedAt', async () => {
  await withServer({}, async ({ url }) => {
    const stale = await call(url, 'update_acceptance_criterion', { id: 'ac_cart_1', patch: { then: 'x' }, expectedUpdatedAt: '2020-01-01T00:00:00.000Z' });
    assert.ok(stale.isError);
    assert.match(stale.content[0].text, /^Conflict:/);
    const good = await call(url, 'update_acceptance_criterion', { id: 'ac_cart_1', patch: { then: 'x' }, expectedUpdatedAt: '2026-11-01T09:00:00.000Z' });
    assert.ok(!good.isError, JSON.stringify(good));
    assert.equal(good.structuredContent.status, 'suggested');
    assert.equal(good.structuredContent.code, 'AC-1');
  });
});

test('list_acceptance_criteria returns the Cart fixture; set_screen_fixture replaces it', async () => {
  await withServer({}, async ({ url }) => {
    const screenDbId = cartScreen();
    const f = (await call(url, 'list_acceptance_criteria', { screenDbId })).structuredContent.fixture;
    assert.match(f.body, /^Persona: Mai/);
    const bad = await call(url, 'set_screen_fixture', { screenDbId, body: 'new', expectedUpdatedAt: null });
    assert.match(bad.content[0].text, /^Conflict:/);
    const r = await call(url, 'set_screen_fixture', { screenDbId, body: 'new', expectedUpdatedAt: f.updatedAt });
    assert.ok(r.structuredContent.updatedAt);
    const after = (await call(url, 'list_acceptance_criteria', { screenDbId })).structuredContent.fixture;
    assert.equal(after.body, 'new');
  });
});

// ---- adoption tools (2026-11-18-existing-project-adoption): overview, flows, AC, shared specs ----
const PRJ = 'prj_shop01';
const cartId = () => loadFixture().screens.find((s) => s.screenCode === 'CART-01').id;

test('set_flow_steps refuses a screen step on an unknown screen and writes nothing', async () => {
  await withServer({}, async ({ url, state }) => {
    const { flow } = (await call(url, 'create_flow', { projectId: PRJ, name: { en: 'Buy' } })).structuredContent;
    assert.equal(flow.code, 'FL-01');
    const r = await call(url, 'set_flow_steps', { flowId: flow.id, steps: [{ kind: 'external', title: { en: 'Email' } }, { kind: 'screen', screenDbId: 'scr_nope' }] });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /steps\[1\]/);
    assert.equal(state.flows.find((f) => f.id === flow.id).steps.length, 0);
    const noId = await call(url, 'set_flow_steps', { flowId: flow.id, steps: [{ kind: 'screen' }] });
    assert.equal(noId.content[0].text, 'steps[0]: kind "screen" needs screenDbId');
  });
});

test('create_flow then set_flow_steps then get_flow returns the steps in order with actor ids', async () => {
  await withServer({}, async ({ url }) => {
    const { actorId, created } = (await call(url, 'upsert_actor', { projectId: PRJ, name: { en: 'Shopper' } })).structuredContent;
    assert.equal(created, true);
    const { flow } = (await call(url, 'create_flow', { projectId: PRJ, name: { en: 'Buy' } })).structuredContent;
    await call(url, 'update_flow', { flowId: flow.id, purpose: { en: 'Buy something' } });
    const set = await call(url, 'set_flow_steps', {
      flowId: flow.id,
      steps: [{ kind: 'screen', screenDbId: cartId(), actorIds: [actorId], note: { en: 'Review the cart' } }, { kind: 'external', title: { en: 'Receipt emailed' } }],
    });
    assert.equal(set.isError, undefined, set.content[0]?.text);
    assert.deepEqual(set.structuredContent.steps.map((s) => [s.n, s.kind]), [[1, 'screen'], [2, 'external']]);
    const got = (await call(url, 'get_flow', { flowId: flow.id })).structuredContent;
    assert.equal(got.flow.purpose, 'Buy something');
    assert.deepEqual(got.steps.map((s) => s.kind), ['screen', 'external']);
    assert.deepEqual(got.steps[0].actors, [{ id: actorId, name: 'Shopper' }]);
    assert.equal(got.steps[0].screen.screenCode, 'CART-01');
    assert.equal(got.steps[1].title, 'Receipt emailed');
    assert.equal((await call(url, 'list_flows', { projectId: PRJ })).structuredContent.flows[0].stepCount, 2);
    const bad = await call(url, 'set_flow_steps', { flowId: flow.id, steps: [{ kind: 'external', title: { en: 'x' }, actorIds: ['act_nope'] }] });
    assert.equal(bad.isError, true);
  });
});

test('get_project_overview returns body, actors and flows written through the tools', async () => {
  await withServer({}, async ({ url }) => {
    const empty = (await call(url, 'get_project_overview', { projectId: PRJ })).structuredContent;
    assert.deepEqual([empty.actors, empty.flows], [[], []]);
    await call(url, 'update_project_overview', { projectId: PRJ, body: { en: 'A shop.' } });
    const { actorId } = (await call(url, 'upsert_actor', { projectId: PRJ, name: { en: 'Admin' }, description: { en: 'Runs it' } })).structuredContent;
    const upd = (await call(url, 'upsert_actor', { projectId: PRJ, actorId, name: { en: 'Owner' } })).structuredContent;
    assert.equal(upd.created, false);
    await call(url, 'create_flow', { projectId: PRJ, name: { en: 'Buy' } });
    const o = (await call(url, 'get_project_overview', { projectId: PRJ })).structuredContent;
    assert.equal(o.overview.body, 'A shop.');
    assert.deepEqual(o.actors, [{ id: actorId, name: 'Owner', description: 'Runs it' }]);
    assert.equal(o.flows[0].code, 'FL-01');
    assert.equal(o.project.id, PRJ);
  });
});

test('create_shared_spec assigns CS-01 and link_shared_spec copies logic and stales the fingerprint', async () => {
  await withServer({}, async ({ url }) => {
    const sid = cartId();
    const fp0 = await fpOf(url, sid);
    const { sharedSpecId, code } = (await call(url, 'create_shared_spec', { projectId: PRJ, name: 'Email format', logic: { en: 'Must be a valid email.' } })).structuredContent;
    assert.equal(code, 'CS-01');
    const listed = (await call(url, 'list_shared_specs', { projectId: PRJ })).structuredContent.sharedSpecs;
    assert.deepEqual(listed.map((s) => [s.id, s.consumerCount, s.logicPreview]), [[sharedSpecId, 0, 'Must be a valid email.']]);
    const link = await call(url, 'link_shared_spec', { nodeId: 'n_cart_coupon', sharedSpecId });
    assert.equal(link.isError, undefined, link.content[0]?.text);
    const spec = (await call(url, 'get_screen_spec', { screenDbId: sid, format: 'json' })).structuredContent;
    const it = spec.items.find((i) => i.id === 'n_cart_coupon');
    assert.equal(it.sharedSpecId, sharedSpecId);
    assert.equal(it.spec.logic, 'Must be a valid email.');
    const got = (await call(url, 'get_shared_spec', { sharedSpecId })).structuredContent;
    assert.deepEqual(got.logic, { en: 'Must be a valid email.' });
    assert.equal(got.consumerCount, 1);
    assert.equal(got.consumers[0].nodeId, 'n_cart_coupon');
    const stale = await call(url, 'update_spec_item', { nodeId: 'n_cart_coupon', expectedFingerprint: fp0, itemName: { en: 'Coupon' } });
    assert.equal(stale.isError, true);
    assert.match(stale.content[0].text, /stale fingerprint/);
    const unknown = await call(url, 'link_shared_spec', { nodeId: 'n_cart_coupon', sharedSpecId: 'ss_nope' });
    assert.equal(unknown.content[0].text, 'Shared spec not found');
  });
});

test('create_acceptance_criteria lands suggested and shows in list_acceptance_criteria', async () => {
  await withServer({}, async ({ url }) => {
    const sid = cartId();
    const r = await call(url, 'create_acceptance_criteria', { screenDbId: sid, items: [{ given: 'g', when: 'w', then: 't', targetIds: ['n_cart_prices'] }, { given: 'g2', when: 'w2', then: 't2', verify: 'manual', targetIds: [] }] });
    assert.equal(r.isError, undefined, r.content[0]?.text);
    assert.equal(r.structuredContent.created.length, 2);
    const listed = (await call(url, 'list_acceptance_criteria', { screenDbId: sid, status: 'suggested' })).structuredContent;
    assert.deepEqual(listed.items.map((a) => [a.code, a.status, a.verify]), [['AC-2', 'suggested', 'auto'], ['AC-3', 'suggested', 'manual']]);
    assert.equal(listed.items[0].targets[0].id, 'n_cart_prices');
    assert.equal(listed.uncoveredRules.length, 0);
    assert.equal((await call(url, 'get_screen_spec', { screenDbId: sid, format: 'json' })).structuredContent.acceptanceCriteria.suggested, 2);
  });
});

test('create_acceptance_criteria refuses a targetId from another screen', async () => {
  await withServer({}, async ({ url, state }) => {
    const sid = cartId();
    const before = (state.acceptanceCriteria[sid] ?? []).length;
    const r = await call(url, 'create_acceptance_criteria', { screenDbId: sid, items: [{ given: 'g', when: 'w', then: 't', targetIds: ['n_cart_qty'] }, { given: 'g', when: 'w', then: 't', targetIds: ['n_sign_email'] }] });
    assert.equal(r.isError, true);
    assert.equal(r.content[0].text, 'A target is not on this screen. Nothing was written.');
    assert.equal((state.acceptanceCriteria[sid] ?? []).length, before);
    const empty = await call(url, 'create_acceptance_criteria', { screenDbId: sid, items: [{ given: '', when: 'w', then: 't', targetIds: [] }] });
    assert.equal(empty.content[0].text, 'given, when and then must each have text. Nothing was written.');
  });
});

// ---- write_screen_spec -----------------------------------------------------------------------

const SPEC = (logic = 'Rule.') => ({ required: true, logic: { en: logic } });

test('write_screen_spec writes sections, items (with section by code and spec) and edits; ids come back in input order', async () => {
  await withServer({}, async ({ url }) => {
    const sid = 'scr_wish01';
    const r = await call(url, 'write_screen_spec', {
      screenDbId: sid,
      expectedFingerprint: await fpOf(url, sid),
      sections: [{ code: 'A', name: { en: 'First' } }, { code: 'B', name: { en: 'Second' } }],
      create: [
        { itemName: { en: 'One' }, itemType: 'Button', section: { code: 'B' }, spec: SPEC('one') },
        { itemName: { en: 'Rule' }, itemType: 'Other', specScope: 'screen', section: { code: 'A' } },
        { itemName: { en: 'Three' }, itemType: 'Text' },
      ],
    });
    assert.equal(r.isError, undefined, r.content?.[0]?.text);
    const out = r.structuredContent;
    assert.deepEqual(out.sections.map((x) => x.code), ['A', 'B']);
    assert.equal(out.created.length, 3);
    assert.equal(out.created[0].ruleCode, undefined);
    assert.match(out.created[1].ruleCode, /^BR-/);
    assert.deepEqual(out.updated, []);
    const spec = (await call(url, 'get_screen_spec', { screenDbId: sid })).structuredContent;
    assert.equal(spec.contentFingerprint, out.newFingerprint);
    const byId = Object.fromEntries(spec.items.map((i) => [i.id, i]));
    assert.equal(byId[out.created[0].nodeId].name, 'One');
    assert.equal(byId[out.created[0].nodeId].sectionId, out.sections[1].sectionId);
    assert.equal(byId[out.created[1].nodeId].sectionId, out.sections[0].sectionId);
    assert.equal(byId[out.created[2].nodeId].name, 'Three');
    // A second call edits what the first wrote, by section id.
    const u = await call(url, 'write_screen_spec', {
      screenDbId: sid,
      expectedFingerprint: out.newFingerprint,
      update: [{ nodeId: out.created[2].nodeId, section: { id: out.sections[0].sectionId }, status: 'draft' }, { nodeId: out.created[0].nodeId, section: null }],
    });
    assert.equal(u.isError, undefined, u.content?.[0]?.text);
    assert.deepEqual(u.structuredContent.updated.map((x) => x.nodeId), [out.created[2].nodeId, out.created[0].nodeId]);
  });
});

test('write_screen_spec is all or nothing: one bad entry leaves the screen as it was and names the entry', async () => {
  await withServer({}, async ({ url }) => {
    const sid = 'scr_wish01';
    const before = await fpOf(url, sid);
    const r = await call(url, 'write_screen_spec', {
      screenDbId: sid,
      expectedFingerprint: before,
      sections: [{ code: 'A', name: { en: 'First' } }],
      create: [{ itemName: { en: 'Good' }, itemType: 'Button', section: { code: 'A' } }, { itemName: { en: 'Bad' }, itemType: 'Nope' }],
    });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /^create\[1\]: /);
    const after = (await call(url, 'get_screen_spec', { screenDbId: sid })).structuredContent;
    assert.equal(after.contentFingerprint, before, 'fingerprint unchanged');
    assert.equal(after.items.length, 0);
    assert.equal(after.sections.length, 0);
    // The entry errors by list, plus the call-level refusals.
    const bad = async (args, re) => {
      const x = await call(url, 'write_screen_spec', { screenDbId: sid, expectedFingerprint: before, ...args });
      assert.equal(x.isError, true);
      assert.match(x.content[0].text, re);
    };
    await bad({ sections: [{ code: 'A', name: { en: 'x' } }, { code: 'A', name: { en: 'y' } }] }, /^sections\[1\]: /);
    await bad({ create: [{ itemName: { en: 'x' }, itemType: 'Text', section: { code: 'ZZ' } }] }, /^create\[0\]: /);
    await bad({ create: [{ itemName: { en: 'x' }, itemType: 'Text', section: { id: 'sec_nope' } }] }, /^create\[0\]: /);
    await bad({ update: [{ nodeId: 'n_nope', status: 'draft' }] }, /^update\[0\]: /);
    await bad({}, /nothing to write/);
    await bad({ sections: [] }, /nothing to write/);
    // A stale fingerprint is one check for the whole call.
    const stale = await call(url, 'write_screen_spec', { screenDbId: sid, expectedFingerprint: 'fp_old', create: [{ itemName: { en: 'x' }, itemType: 'Text' }] });
    assert.match(stale.content[0].text, /stale fingerprint/);
  });
});

test('write_screen_spec refuses the same node twice, a node of another screen, and shared-spec logic', async () => {
  await withServer({}, async ({ url }) => {
    const sid = 'scr_cart01';
    const fp0 = await fpOf(url, sid);
    const bad = async (update, re) => {
      const x = await call(url, 'write_screen_spec', { screenDbId: sid, expectedFingerprint: fp0, update });
      assert.equal(x.isError, true);
      assert.match(x.content[0].text, re);
    };
    await bad([{ nodeId: 'n_cart_qty', status: 'draft' }, { nodeId: 'n_cart_qty', itemType: 'Text' }], /^update\[1\]: .*same node/);
    await bad([{ nodeId: 'n_sign_email', status: 'draft' }], /^update\[0\]: /);
    const many = Array.from({ length: 101 }, (_, i) => ({ itemName: { en: `i${i}` }, itemType: 'Text' }));
    const tooMany = await call(url, 'write_screen_spec', { screenDbId: sid, expectedFingerprint: fp0, create: many });
    assert.equal(tooMany.isError, true);
    assert.match(tooMany.content[0].text, /too many/);
  });
});

test('write_screen_spec: a shared-spec-linked item refuses spec.logic', async () => {
  const fixture = loadFixture();
  fixture.screens.find((s) => s.id === 'scr_cart01').items.find((i) => i.id === 'n_cart_qty').sharedSpecId = 'shared_x';
  await withServer({ fixture }, async ({ url }) => {
    const sid = 'scr_cart01';
    const x = await call(url, 'write_screen_spec', { screenDbId: sid, expectedFingerprint: await fpOf(url, sid), update: [{ nodeId: 'n_cart_qty', spec: { logic: { en: 'new' } } }] });
    assert.equal(x.isError, true);
    assert.match(x.content[0].text, /^update\[0\]: .*shared spec/);
  });
});

test('create_spec_item takes sectionId and spec; preview_design_html maxImages 0 returns only the JSON part', async () => {
  await withServer({}, async ({ url }) => {
    const sid = 'scr_cart01';
    const r = await call(url, 'create_spec_item', { screenDbId: sid, expectedFingerprint: await fpOf(url, sid), itemName: { en: 'Gift note' }, itemType: 'Textbox', sectionId: 'sec_cart_summary', spec: SPEC('gift') });
    assert.equal(r.isError, undefined, r.content?.[0]?.text);
    const spec = (await call(url, 'get_screen_spec', { screenDbId: sid })).structuredContent;
    assert.equal(spec.items.find((i) => i.id === r.structuredContent.nodeId).sectionId, 'sec_cart_summary');
    const bad = await call(url, 'create_spec_item', { screenDbId: sid, expectedFingerprint: r.structuredContent.newFingerprint, itemName: { en: 'x' }, itemType: 'Text', sectionId: 'sec_nope' });
    assert.equal(bad.isError, true);
    assert.doesNotMatch(bad.content[0].text, /^create\[0\]/);
    const half = await call(url, 'create_spec_item', { screenDbId: sid, expectedFingerprint: r.structuredContent.newFingerprint, itemName: { en: 'x' }, itemType: 'Text', spec: { required: true } });
    assert.equal(half.isError, true);
    const { html } = (await call(url, 'get_design_html', { designId: 'des_sign01' })).structuredContent;
    const withImg = await call(url, 'preview_design_html', { screenId: 'scr_chk01', html });
    assert.ok(withImg.content.some((c) => c.type === 'image'));
    const noImg = await call(url, 'preview_design_html', { screenId: 'scr_chk01', html, maxImages: 0 });
    assert.equal(noImg.isError, undefined, noImg.content?.[0]?.text);
    assert.deepEqual(noImg.structuredContent.imagesOmitted, withImg.structuredContent.designs.map((d) => d.label));
    assert.deepEqual(noImg.content.map((c) => c.type), ['text']);
  });
});

test('screen versions: a baseline, a write with a reason, historical reads and a version diff', async () => {
  await withServer({}, async ({ url }) => {
    const fp0 = await fpOf(url, 'scr_cart01');
    const w = await call(url, 'update_spec_item', { nodeId: 'n_cart_qty', expectedFingerprint: fp0, itemName: { en: 'Qty' }, reason: 'rename for clarity' });
    assert.ok(!w.isError, JSON.stringify(w));
    const list = (await call(url, 'list_screen_versions', { screenCode: 'CART-01', projectId: 'prj_shop01' })).structuredContent;
    assert.equal(list.total, 2);
    assert.deepEqual(list.versions.map((v) => v.number), [2, 1]);
    assert.equal(list.versions[0].reason, 'rename for clarity');
    assert.equal(list.versions[0].changes.itemsChanged, 1);
    assert.equal(list.versions[1].changes, null);
    assert.equal(list.versions[1].source, 'baseline');
    assert.equal(list.versions[1].reason, 'baseline');

    const old = await call(url, 'get_screen_spec', { screenDbId: 'scr_cart01', version: 1 });
    assert.match(old.content[0].text, /^> Version 1 of CART-01 \(.+\): historical, not the current spec\./);
    assert.equal(old.structuredContent.items.find((i) => i.id === 'n_cart_qty').name, 'Quantity stepper');
    assert.equal(old.structuredContent.historical.version, 1);
    const now = await call(url, 'get_screen_spec', { screenDbId: 'scr_cart01' });
    assert.equal(now.structuredContent.items.find((i) => i.id === 'n_cart_qty').name, 'Qty');
    assert.equal(now.structuredContent.historical, undefined);

    const diff = (await call(url, 'diff_screen_spec', { screenDbId: 'scr_cart01', fromVersion: 1 })).structuredContent;
    assert.equal(diff.counts.changed, 1);
    assert.equal(diff.unchanged, false);
    const missing = await call(url, 'get_screen_spec', { screenDbId: 'scr_cart01', version: 9 });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /latest is 2/);

    // Same tool, no new reason: merges. A new reason: a new version.
    const fp1 = await fpOf(url, 'scr_cart01');
    await call(url, 'update_spec_item', { nodeId: 'n_cart_qty', expectedFingerprint: fp1, itemName: { en: 'Quantity' } });
    assert.equal((await call(url, 'list_screen_versions', { screenDbId: 'scr_cart01' })).structuredContent.total, 2);
    const fp2 = await fpOf(url, 'scr_cart01');
    await call(url, 'update_spec_item', { nodeId: 'n_cart_qty', expectedFingerprint: fp2, itemName: { en: 'Qty' }, reason: 'again' });
    assert.equal((await call(url, 'list_screen_versions', { screenDbId: 'scr_cart01' })).structuredContent.total, 3);
  });
});

test('screen versions: a fixture screen can seed its history', async () => {
  const fixture = applyFixturePatch(loadFixture(), [{ path: '/screens/0/versions', add: true, value: [{ updatedAt: '2026-11-01T09:00:00.000Z', actorName: 'Ann', reason: 'first draft' }, { updatedAt: '2026-11-05T09:00:00.000Z', actorName: 'Bo', reason: null, events: [{ kind: 'approved', at: '2026-11-05T10:00:00.000Z', actorName: 'Cy', note: null }] }] }]);
  await withServer({ fixture }, async ({ url }) => {
    const code = fixture.screens[0].screenCode;
    const list = (await call(url, 'list_screen_versions', { screenCode: code, limit: 1 })).structuredContent;
    assert.equal(list.total, 2);
    assert.equal(list.versions.length, 1);
    assert.equal(list.versions[0].number, 2);
    assert.equal(list.versions[0].events[0].kind, 'approved');
    const early = await call(url, 'get_screen_spec', { screenCode: code, at: '2026-10-01T00:00:00Z' });
    assert.equal(early.isError, true);
    assert.match(early.content[0].text, /history starts at 2026-11-01/);
  });
});

// The agent-first operations (plan 2026-11-25 C3), answered minimally so the CLI can run against the fake.
test('agent-first operations: brief, Q&A, AC confirmation, languages and the checklist stubs', async () => {
  const fixture = applyFixturePatch(loadFixture(), [
    { path: '/questions', add: true, value: [{ id: 'q_1', projectId: 'prj_shop01', code: 'Q-1', status: 'open', question: { en: 'Max coupon?' }, answer: null, screenDbId: 'scr_cart01' }] },
    { path: '/checklist', add: true, value: { import: { screens: [{ screenCode: 'CART-01', ac: [{ code: 'AC-1', result: 'ng', rows: 2, failing: ['R2'] }] }], unmatchedSheets: [], rowsWithoutScreen: 0, unknownResults: {} } } },
    { path: '/projects/0/myRoles', value: ['viewer', 'editor', 'maintainer'] },
  ]);
  const server = await startFakeMcp({ fixture, key: 'k' });
  try {
    const call = async (name, args) => {
      const res = await fetch(server.url.replace(/\/mcp$/, '/api/mcp'), { method: 'POST', headers: { authorization: 'Bearer k', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      return (await res.json()).result;
    };
    const P = 'prj_shop01';
    assert.match((await call('get_project_brief', { projectId: P })).structuredContent.lines.join('\n'), /1 question\(s\) waiting for the client/);
    assert.equal((await call('answer_question', { projectId: P, code: 'Q-1', answer: { en: '500' } })).structuredContent.status, 'answered');
    assert.match((await call('set_question_status', { projectId: P, code: 'Q-1', status: 'closed' })).content[0].text, /resolution is required/);
    assert.equal((await call('set_question_status', { projectId: P, code: 'Q-1', status: 'closed', resolution: 'Spec #3 max 500' })).structuredContent.status, 'closed');
    assert.deepEqual((await call('create_questions', { projectId: P, questions: [{ question: { en: 'Who may cancel?' } }] })).structuredContent.created.map((q) => q.code), ['Q-2']);
    const confirmed = (await call('confirm_acceptance_criteria', { screenCode: 'CART-01', codes: ['AC-1', 'AC-99'] })).structuredContent;
    assert.deepEqual(confirmed.unknown, ['AC-99']);
    assert.deepEqual((await call('set_project_languages', { projectId: P, languages: ['ja', 'en'], primaryLanguage: 'ja' })).structuredContent, { languages: ['ja', 'en'], primaryLanguage: 'ja' });
    const file = { projectId: P, fileBase64: Buffer.from('x').toString('base64'), fileName: 'r.xlsx', profile: { name: 'p' } };
    assert.equal((await call('checklist_import', { ...file, dryRun: true })).structuredContent.recorded, undefined);
    assert.deepEqual((await call('checklist_import', file)).structuredContent.recorded.updated, ['CART-01 AC-1']);
    assert.deepEqual((await call('checklist_inspect', file)).structuredContent, { sheets: [] });
    assert.equal((await call('checklist_update', { ...file, updates: [{ id: 'R1', result: 'Pass' }] })).structuredContent.updated, 1);
    assert.equal((await call('checklist_export', { projectId: P, profile: { name: 'p' }, rows: [{ group: 'G' }, { screen: 'CART-01', id: 'R1', ac: [1] }] })).structuredContent.rows, 1);
    assert.equal((await call('checklist_inspect', { ...file, fileName: 'r.docx' })).isError, true);
  } finally {
    await server.close();
  }
});
