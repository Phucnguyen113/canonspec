// buildBundle is what decides which specs reach a customer: the in-app viewer and the
// self-contained HTML export are the same engine fed by the same bundle. It had no test at
// all -- specbundle-no-comments.test.ts guards the contract's SHAPE but explicitly cannot
// exercise buildBundle, and its header says apps/web has no Prisma-backed harness. That was
// true when it was written; this one exists now, so the filters are pinned here.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { buildBundle } from '@/lib/build-bundle';
import { confirmAnchorsByAgentCore, createSpecItemCore, reAnchorSpecItemCore } from '@/lib/spec-write/spec-items-core';
import { saveSpecDetailCore } from '@/lib/spec-write/spec-detail-core';
import { createAcCore, setFixtureCore } from '@/lib/ac/ac-write-core';
import {
  actorFor,
  createTestDesign,
  createTestNode,
  createTestProject,
  createTestScreen,
  createTestSharedSpec,
  createTestSpec,
  createTestUser,
  loc,
} from './support/fixtures';
import { loadProjectSpecGraph } from '@/lib/spec-graph/load-graph';
import { resetUnitTestDb } from './support/reset-db';

const BBOX = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

async function screenWithDesign() {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id);
  const design = await createTestDesign(screen.id);
  return { screen, design };
}

async function withSpec(nodeId: string, logic = loc('rule text')) {
  await prisma.spec.create({ data: { nodeId, required: false, logic: logic as unknown as object } });
}

describe('buildBundle: design items (pre-existing behaviour, pinned)', () => {
  beforeEach(resetUnitTestDb);

  it('includes a confirmed, anchored, included item', async () => {
    const { screen, design } = await screenWithDesign();
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed' });
    await withSpec(node.id);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.nodes.map((n) => n.id)).toEqual([node.id]);
    expect(bundle.specs[node.id]).toBeDefined();
  });

  it.each(['suggested', 'stale'])('excludes an anchored item whose anchorStatus is %s', async (anchorStatus) => {
    const { screen, design } = await screenWithDesign();
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus });
    await withSpec(node.id);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.nodes).toHaveLength(0);
    expect(bundle.specs[node.id]).toBeUndefined();
  });

  // The state every unanchored item is really in -- no designId, no bbox -- rather than the
  // contradictory designId+bbox+'none' combination the schema's own invariant rules out.
  it('excludes a genuinely unanchored node-scoped item', async () => {
    const { screen } = await screenWithDesign();
    const node = await createTestNode(screen.id, { anchorStatus: 'none' });
    await withSpec(node.id);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.nodes).toHaveLength(0);
    expect(bundle.specs[node.id]).toBeUndefined();
    expect('logic' in bundle).toBe(false);
  });

  it('excludes an excluded item even when fully anchored', async () => {
    const { screen, design } = await screenWithDesign();
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed', include: false });
    await withSpec(node.id);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.nodes).toHaveLength(0);
    expect(bundle.specs[node.id]).toBeUndefined();
  });

  // A screen gets spec items (often from an agent, over MCP) before it gets a design. Its business
  // logic needs no design to be read, so the bundle must not refuse to exist without one.
  it('builds a bundle for a screen with no design, carrying its published business logic', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const logic = await createTestNode(screen.id, { specScope: 'screen', status: 'review', itemName: loc('Múi giờ') });
    await withSpec(logic.id, loc('all times are JST'));
    const unanchored = await createTestNode(screen.id, { anchorStatus: 'none' });
    await withSpec(unanchored.id);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.designs).toEqual([]);
    expect(bundle.nodes).toEqual([]);
    expect(bundle.specs[unanchored.id]).toBeUndefined();
    expect(bundle.logic?.map((l) => l.id)).toEqual([logic.id]);
  });

  it('builds an empty bundle for a screen with no design and nothing published', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.designs).toEqual([]);
    expect('logic' in bundle).toBe(false);
  });
});

describe('buildBundle: business-logic items', () => {
  beforeEach(resetUnitTestDb);

  async function logicNode(screenId: string, overrides: { status?: string; include?: boolean } = {}) {
    const node = await createTestNode(screenId, {
      specScope: 'screen',
      itemName: loc('Múi giờ'),
      status: overrides.status ?? 'review',
      include: overrides.include ?? true,
    });
    await withSpec(node.id, loc('all times are JST'));
    return node;
  }

  // The publish gate. An anchored item needs a human-confirmed anchor to ship; a business-logic
  // item has no anchor to confirm, so `status` off 'draft' is the equivalent human step. Without
  // it, `include` (true by default at create) would be the only thing between an agent- or
  // import-authored rule and a customer's file.
  it('excludes a draft item from both the bundle and the specs map', async () => {
    const { screen } = await screenWithDesign();
    const node = await logicNode(screen.id, { status: 'draft' });

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.logic).toBeUndefined();
    expect(bundle.specs[node.id]).toBeUndefined();
  });

  it('keeps the gate closed for a status it does not recognise', async () => {
    const { screen } = await screenWithDesign();
    await logicNode(screen.id, { status: 'something-else' });

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.logic).toBeUndefined();
  });

  it.each(['review', 'approved'])('includes an item once a human moves it to %s', async (status) => {
    const { screen } = await screenWithDesign();
    const node = await logicNode(screen.id, { status });

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.logic).toHaveLength(1);
    expect(bundle.logic?.[0]).toMatchObject({ id: node.id, badge: node.badgeNumber });
    expect(bundle.logic?.[0].logic.vi).toBe('all times are JST');
  });

  it('ships ruleNumber on the logic item', async () => {
    const { screen } = await screenWithDesign();
    const node = await createTestNode(screen.id, { specScope: 'screen', status: 'review', ruleNumber: 6 });
    await withSpec(node.id, loc('all times are JST'));
    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.logic?.[0].ruleNumber).toBe(6);
  });

  // The whole reason SpecLogicItem carries its own `logic`: a converted item still holds
  // required/min/max/formatPlaceholder in its Spec row, and the entire bundle is serialized
  // into window.__BUNDLE__ in the export. A specs entry would put those in front of a customer
  // with View Source, attached to a rule they mean nothing for -- invisibly, since nothing
  // renders them.
  it('gives a published logic item NO specs entry, so stale constraint values never ship', async () => {
    const { screen } = await screenWithDesign();
    const node = await createTestNode(screen.id, { specScope: 'screen', status: 'review' });
    await prisma.spec.create({
      data: {
        nodeId: node.id,
        required: true,
        min: 'today',
        formatPlaceholder: 'yyyy/mm/dd',
        logic: loc('all times are JST') as unknown as object,
      },
    });

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.logic).toHaveLength(1);
    expect(bundle.specs[node.id]).toBeUndefined();
    expect(JSON.stringify(bundle)).not.toContain('yyyy/mm/dd');
  });

  it('never puts a business-logic item in nodes, so viewer geometry never sees one', async () => {
    const { screen } = await screenWithDesign();
    await logicNode(screen.id);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.nodes).toHaveLength(0);
    expect(bundle.logic).toHaveLength(1);
  });

  it('excludes an excluded business-logic item whatever its status', async () => {
    const { screen } = await screenWithDesign();
    await logicNode(screen.id, { status: 'approved', include: false });

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.logic).toBeUndefined();
  });

  // Should be unreachable after the write-side guards, but this is the filter that produces a
  // file a customer downloads and cannot be corrected afterwards -- so the exclusion is a
  // clause here, not a property asserted only of the write paths.
  it('keeps a (should-be-impossible) screen-scoped item with a confirmed anchor out of nodes', async () => {
    const { screen, design } = await screenWithDesign();
    const node = await createTestNode(screen.id, {
      designId: design.id,
      bbox: BBOX,
      anchorStatus: 'confirmed',
      specScope: 'screen',
      status: 'review',
    });
    await withSpec(node.id);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.nodes).toHaveLength(0);
    expect(bundle.logic).toHaveLength(1);
  });

  // The invariant the MCP suite's `write-anchor-tools.test.ts:306` was MEANT to protect. That
  // one asserts a field value (anchorStatus !== 'confirmed'), which stays true -- and useless --
  // for a business-logic item, because such an item never needed a confirmed anchor to begin
  // with. This asserts the property itself: nothing a machine writes reaches a customer without
  // a human step. createSpecItemCore is the core the create_spec_item tool calls.
  it('never lets an agent-created item reach the bundle without a human step', async () => {
    const { screen } = await screenWithDesign();
    const user = await createTestUser({ role: 'editor' });

    for (const specScope of ['node', 'screen'] as const) {
      const created = await createSpecItemCore(
        actorFor(user),
        screen.id,
        { itemName: loc(`agent ${specScope}`), itemType: 'Other', specScope },
      );
      expect(created.success).toBe(true);
      if (!created.success) return;
      // Asserted, not fired and forgotten: if this ever starts failing, no Spec row is created,
      // the `node.spec != null` filter short-circuits, and the assertions below would pass for
      // entirely the wrong reason.
      const saved = await saveSpecDetailCore(actorFor(user), created.data.node.id, {
        spec: { required: false, logic: loc('agent-authored text') },
      });
      expect(saved.success).toBe(true);

      const bundle = await buildBundle(screen.id, { lang: 'vi' });
      expect(bundle.nodes.map((n) => n.id)).not.toContain(created.data.node.id);
      expect(bundle.logic?.map((l) => l.id) ?? []).not.toContain(created.data.node.id);
      expect(bundle.specs[created.data.node.id]).toBeUndefined();
      expect(JSON.stringify(bundle)).not.toContain('agent-authored text');
    }
  });

  // The sequence that actually defeated the first version of this gate: create, then PUBLISH by
  // writing status. `update_spec_item` accepts `status` as ordinary authoring, so the gate was
  // a gate the gated party could open -- two tool calls put fully machine-authored text into a
  // customer's export. Both calls need only the editor role create_spec_item already requires.
  it('never lets a machine publish a business-logic item by writing its status', async () => {
    const { screen } = await screenWithDesign();
    const user = await createTestUser({ role: 'editor' });

    const created = await createSpecItemCore(actorFor(user), screen.id, {
      itemName: loc('machine rule'),
      itemType: 'Other',
      specScope: 'screen',
    });
    expect(created.success).toBe(true);
    if (!created.success) return;

    const published = await saveSpecDetailCore(
      actorFor(user),
      created.data.node.id,
      { status: 'review', spec: { required: false, logic: loc('MACHINE AUTHORED, NO HUMAN') } },
      { machineWrite: true },
    );
    expect(published.success).toBe(false);
    if (!published.success) expect(published.error).toMatch(/only be published by a person/);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(JSON.stringify(bundle)).not.toContain('MACHINE AUTHORED');
  });

  // ...while a human doing the same thing through the UI path is exactly how it is meant to work.
  it('lets a human publish the same item through the UI path', async () => {
    const { screen } = await screenWithDesign();
    const user = await createTestUser({ role: 'editor' });

    const created = await createSpecItemCore(actorFor(user), screen.id, {
      itemName: loc('human rule'),
      itemType: 'Other',
      specScope: 'screen',
    });
    if (!created.success) return;
    const published = await saveSpecDetailCore(actorFor(user), created.data.node.id, {
      status: 'review',
      spec: { required: false, logic: loc('reviewed by a person') },
    });
    expect(published.success).toBe(true);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.logic?.map((l) => l.id)).toContain(created.data.node.id);
  });

  // A machine may still retract its own draft, and may write content freely.
  it('still lets a machine write content and set status back to draft', async () => {
    const { screen } = await screenWithDesign();
    const user = await createTestUser({ role: 'editor' });
    const created = await createSpecItemCore(actorFor(user), screen.id, {
      itemName: loc('machine draft'),
      itemType: 'Other',
      specScope: 'screen',
    });
    if (!created.success) return;

    const written = await saveSpecDetailCore(
      actorFor(user),
      created.data.node.id,
      { status: 'draft', spec: { required: false, logic: loc('drafted by machine') } },
      { machineWrite: true },
    );
    expect(written.success).toBe(true);
  });

  // The half the test above cannot reach on its own. An MCP-created item is unanchored, so it
  // is excluded by the `bbox != null` check whether or not the anchorStatus gate exists --
  // verified by deleting that gate and watching the test above stay green. The agent path that
  // actually depends on it is create-then-anchor, which lands 'suggested' and must STILL be
  // absent until a human confirms.
  it('never lets an agent-anchored item reach the bundle either', async () => {
    const { screen, design } = await screenWithDesign();
    const user = await createTestUser({ role: 'editor' });

    const created = await createSpecItemCore(actorFor(user), screen.id, { itemName: loc('agent item'), itemType: 'Other' });
    expect(created.success).toBe(true);
    if (!created.success) return;
    await saveSpecDetailCore(actorFor(user), created.data.node.id, {
      spec: { required: false, logic: loc('agent-anchored text') },
    });

    // 'agent' is the source the anchor_spec_item tool passes; it can never yield 'confirmed'.
    const anchored = await reAnchorSpecItemCore(
      actorFor(user),
      created.data.node.id,
      { bbox: BBOX, designId: design.id },
      'agent',
    );
    expect(anchored.success).toBe(true);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.nodes.map((n) => n.id)).not.toContain(created.data.node.id);
    expect(JSON.stringify(bundle)).not.toContain('agent-anchored text');
  });

  it('ships an agent-anchored item once an agent confirms it after review', async () => {
    const { screen, design } = await screenWithDesign();
    const user = await createTestUser({ role: 'editor' });
    const created = await createSpecItemCore(actorFor(user), screen.id, { itemName: loc('agent item'), itemType: 'Other' });
    expect(created.success).toBe(true);
    if (!created.success) return;
    await saveSpecDetailCore(actorFor(user), created.data.node.id, { spec: { required: false, logic: loc('agent-confirmed text') } });
    await reAnchorSpecItemCore(actorFor(user), created.data.node.id, { bbox: BBOX, designId: design.id }, 'agent');

    const confirmed = await confirmAnchorsByAgentCore(actorFor(user), screen.id, [created.data.node.id], 'round 1 clean', { via: 'agent' });
    expect(confirmed.success).toBe(true);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.nodes.map((n) => n.id)).toContain(created.data.node.id);
  });

  it('omits the logic key entirely when a screen has no publishable business logic', async () => {
    const { screen, design } = await screenWithDesign();
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed' });
    await withSpec(node.id);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect('logic' in bundle).toBe(false);
  });

  it('orders logic items by badge, matching how the board numbers them', async () => {
    const { screen } = await screenWithDesign();
    const second = await createTestNode(screen.id, { specScope: 'screen', status: 'review', badgeNumber: 26 });
    const first = await createTestNode(screen.id, { specScope: 'screen', status: 'review', badgeNumber: 2 });
    await withSpec(second.id);
    await withSpec(first.id);

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.logic?.map((l) => l.badge)).toEqual([2, 26]);
  });

  // A rule with no Spec row has nothing to say, so it must not ship as a bare name.
  it('excludes a business-logic item that has no spec row yet', async () => {
    const { screen } = await screenWithDesign();
    await createTestNode(screen.id, { specScope: 'screen', status: 'review' });

    const bundle = await buildBundle(screen.id, { lang: 'vi' });
    expect(bundle.logic).toBeUndefined();
  });
});

describe('buildBundle: refs', () => {
  beforeEach(resetUnitTestDb);

  async function referencedScreen() {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'Ad_A' });
    const design = await createTestDesign(screen.id);
    const shared = await createTestSharedSpec(project.id, { code: 'CS-09', name: 'Bí mật nội bộ', logic: loc('giờ JST') });
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed' });
    await createTestSpec(node.id, { logic: loc(`Theo [@CS-09 Bí mật nội bộ](spec:shared/${shared.id})`) });
    return { project, screen, node, shared };
  }

  it('omits refs when the caller passes no graph (unchanged behaviour)', async () => {
    const { screen } = await referencedScreen();
    expect((await buildBundle(screen.id, { lang: 'vi' })).refs).toBeUndefined();
  });

  it('scrubs shared-spec labels out of a customer bundle, logic included', async () => {
    const { project, screen, shared } = await referencedScreen();
    const loaded = (await loadProjectSpecGraph(project.id))!;
    const bundle = await buildBundle(screen.id, {
      lang: 'vi',
      refs: { graph: loaded.graph, languages: loaded.input.languages, audience: 'customer', hrefFor: () => undefined },
    });
    const file = JSON.stringify(bundle);
    expect(file).not.toContain('CS-09');
    expect(file).not.toContain('Bí mật nội bộ');
    expect(bundle.refs?.targets[`shared:${shared.id}`]).toMatchObject({ kind: 'shared', label: {}, sharedLogic: { vi: 'giờ JST' } });
  });

  it('keeps labels for the team audience', async () => {
    const { project, screen, shared } = await referencedScreen();
    const loaded = (await loadProjectSpecGraph(project.id))!;
    const bundle = await buildBundle(screen.id, {
      lang: 'vi',
      refs: { graph: loaded.graph, languages: loaded.input.languages, audience: 'team', hrefFor: () => undefined },
    });
    expect(bundle.refs?.targets[`shared:${shared.id}`].label.vi).toBe('Bí mật nội bộ ·CS-09');
  });

  it('sets showCodesDefault from the audience, false without refs', async () => {
    const { project, screen } = await referencedScreen();
    const loaded = (await loadProjectSpecGraph(project.id))!;
    const mk = (audience: 'team' | 'customer') => buildBundle(screen.id, { lang: 'vi', refs: { graph: loaded.graph, languages: loaded.input.languages, audience, hrefFor: () => undefined } });
    expect((await mk('team')).showCodesDefault).toBe(true);
    expect((await mk('customer')).showCodesDefault).toBe(false);
    expect((await buildBundle(screen.id, { lang: 'vi' })).showCodesDefault).toBe(false);
  });

  // Bundle size: a rule of this screen is already in bundle.logic, so its ref target carries no
  // second copy (the viewer reads it there); an item on another screen still carries its text.
  it('writes an in-bundle rule text once and keeps a peek copy only for another screen', async () => {
    const { project, screen, node } = await referencedScreen();
    const rule = await createTestNode(screen.id, { specScope: 'screen', status: 'review', ruleNumber: 1 });
    await createTestSpec(rule.id, { logic: loc('Văn bản quy tắc chỉ một lần') });
    const otherScreen = await createTestScreen(project.id, { screenId: 'Ad_B' });
    const otherDesign = await createTestDesign(otherScreen.id);
    const far = await createTestNode(otherScreen.id, { designId: otherDesign.id, bbox: BBOX, anchorStatus: 'confirmed' });
    await createTestSpec(far.id, { logic: loc('Văn bản màn khác') });
    await prisma.spec.update({
      where: { nodeId: node.id },
      data: { logic: loc(`Xem [@R](spec:node/${rule.id}) và [@F](spec:node/${far.id})`) as unknown as object },
    });
    const loaded = (await loadProjectSpecGraph(project.id))!;
    for (const audience of ['team', 'customer'] as const) {
      const bundle = await buildBundle(screen.id, { lang: 'vi', refs: { graph: loaded.graph, languages: loaded.input.languages, audience, hrefFor: () => undefined } });
      const file = JSON.stringify(bundle);
      // Once per language (bundle.logic), never again in refs.
      expect(file.split('Văn bản quy tắc chỉ một lần').length - 1).toBe(Object.keys(loc('x')).length);
      expect(bundle.refs?.targets[`node:${rule.id}`].peek).toBeUndefined();
      expect(bundle.refs?.targets[`node:${far.id}`].peek).toEqual(loc('Văn bản màn khác'));
    }
  });

  it('scrubs shared-spec labels out of a screen-scoped logic item', async () => {
    const { project, screen, shared } = await referencedScreen();
    const item = await createTestNode(screen.id, { specScope: 'screen', status: 'review' });
    await createTestSpec(item.id, { logic: loc(`Rule [@CS-09 Bí mật nội bộ](spec:shared/${shared.id})`) });
    const loaded = (await loadProjectSpecGraph(project.id))!;
    const bundle = await buildBundle(screen.id, {
      lang: 'vi',
      refs: { graph: loaded.graph, languages: loaded.input.languages, audience: 'customer', hrefFor: () => undefined },
    });
    expect(bundle.logic?.some((l) => l.id === item.id)).toBe(true);
    const file = JSON.stringify(bundle);
    expect(file).not.toContain('CS-09');
    expect(file).not.toContain('Bí mật nội bộ');
  });
});

// Acceptance criteria and the shared fixture are for QA and agents only. This pins that no
// code path ever copies them into a SpecBundle, in either audience.
describe('buildBundle: acceptance criteria never leak', () => {
  beforeEach(resetUnitTestDb);

  it.each(['team', 'customer'] as const)('keeps AC and fixture text out of the %s bundle', async (audience) => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'Ad_AC' });
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed' });
    await withSpec(node.id);

    const author = { actorId: user.id, via: 'ui' as const };
    const created = await createAcCore(author, screen.id, [
      { given: 'AC_SECRET_GIVEN', when: 'AC_SECRET_WHEN', then: 'AC_SECRET_THEN', targetIds: [node.id] },
    ]);
    expect(created.success).toBe(true);
    expect((await setFixtureCore(author, screen.id, 'AC_SECRET_FIXTURE', null)).success).toBe(true);

    const loaded = (await loadProjectSpecGraph(project.id))!;
    const bundle = await buildBundle(screen.id, {
      lang: 'vi',
      refs: { graph: loaded.graph, languages: loaded.input.languages, audience, hrefFor: () => undefined },
    });
    expect(bundle.nodes.map((n) => n.id)).toEqual([node.id]); // the bundle is real, not empty
    const file = JSON.stringify(bundle);
    for (const s of ['AC_SECRET_GIVEN', 'AC_SECRET_WHEN', 'AC_SECRET_THEN', 'AC_SECRET_FIXTURE']) expect(file).not.toContain(s);
  });
});
