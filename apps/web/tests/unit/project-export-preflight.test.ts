// The ZIP export's index page prints an item count per screen, computed from its OWN copy of
// build-bundle's predicates rather than by building a bundle per screen. A second copy of the
// rule that decides what a customer sees is exactly the thing that drifts, so the copy is
// pinned here against the same cases build-bundle.test.ts pins the original against.
//
// It drifted once already: the project-ZIP feature and the business-logic feature were built on
// separate branches, merged cleanly, and left an index that printed "0 items" beside a screen
// file containing a full set of rules.
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

import { prisma } from '@/lib/prisma';
import { preflightProjectExport } from '@/lib/export/build-project-zip';
import {
  createTestActor,
  createTestDesign,
  createTestFlow,
  createTestFlowStep,
  createTestNode,
  createTestOverview,
  createTestProject,
  createTestScreen,
  loc,
} from './support/fixtures';
import { resetUnitTestDb } from './support/reset-db';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { actorFor, createTestUser } from './support/fixtures';

const BBOX = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };

async function withSpec(nodeId: string) {
  await prisma.spec.create({ data: { nodeId, required: false, logic: loc('rule') as unknown as object } });
}

describe('preflightProjectExport item count', () => {
  beforeEach(resetUnitTestDb);

  it('counts published business-logic items, not just anchored ones', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await createTestDesign(screen.id);

    const anchored = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed' });
    await withSpec(anchored.id);
    const logic = await createTestNode(screen.id, { specScope: 'screen', status: 'review', badgeNumber: 2 });
    await withSpec(logic.id);

    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.screens[0].itemCount).toBe(2);
  });

  it('excludes a draft business-logic item, matching the export it labels', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await createTestDesign(screen.id);
    const logic = await createTestNode(screen.id, { specScope: 'screen', status: 'draft' });
    await withSpec(logic.id);

    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.screens[0].itemCount).toBe(0);
  });

  it('excludes a business-logic item with no spec row', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await createTestDesign(screen.id);
    await createTestNode(screen.id, { specScope: 'screen', status: 'review' });

    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.screens[0].itemCount).toBe(0);
  });

  it.each(['suggested', 'stale', 'none'])('excludes a design item whose anchorStatus is %s', async (anchorStatus) => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus });
    await withSpec(node.id);

    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.screens[0].itemCount).toBe(0);
  });

  it('excludes an excluded item of either scope', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await createTestDesign(screen.id);
    const a = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed', include: false });
    await withSpec(a.id);
    const b = await createTestNode(screen.id, { specScope: 'screen', status: 'review', include: false, badgeNumber: 2 });
    await withSpec(b.id);

    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.screens[0].itemCount).toBe(0);
  });

  it('reports written-but-unconfirmed items as excluded', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const design = await createTestDesign(screen.id);
    const confirmed = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed' });
    await withSpec(confirmed.id);
    const suggested = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'suggested', badgeNumber: 2 });
    await withSpec(suggested.id);

    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.screens[0].coverage).toEqual({
      exported: 1,
      excludedWritten: 1,
      exportedUnwritten: 0,
      exportedDraft: 1,
      excludedDraftLogic: 0,
      exportedAgentConfirmed: 0,
    });
  });

  // Spec often exists before a design does (an agent writes it over MCP first). Such a screen's
  // business logic is still worth handing over, so it is exported, not skipped.
  it('exports a screen with no design, counting its published business logic', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const logic = await createTestNode(screen.id, { specScope: 'screen', status: 'review' });
    await withSpec(logic.id);

    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.screens.map((s) => s.id)).toEqual([screen.id]);
    expect(preflight?.screens[0].itemCount).toBe(1);
    expect(preflight && 'skipped' in preflight).toBe(false);
  });
});

describe('preflightProjectExport overview and flows', () => {
  beforeEach(resetUnitTestDb);

  it('loads the overview with its actors and each flow with its steps in order', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'A_01', name: 'Cart' });
    await createTestDesign(screen.id);
    const overview = await createTestOverview(project.id, { body: loc('Goal') });
    const second = await createTestActor(overview.id, { name: loc('Admin'), order: 1 });
    const first = await createTestActor(overview.id, { name: loc('Customer'), order: 0 });
    const later = await createTestFlow(project.id, { code: 'FL-02', order: 1 });
    const flow = await createTestFlow(project.id, { code: 'FL-01', name: loc('Order'), order: 0 });
    await createTestFlowStep(flow.id, { order: 1, title: loc('VNPay'), note: loc('pay') });
    await createTestFlowStep(flow.id, { order: 0, screenId: screen.id, actorIds: [second.id, first.id], note: loc('pick') });

    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.overview?.body).toEqual(loc('Goal'));
    expect(preflight?.overview?.actors.map((a) => a.id)).toEqual([first.id, second.id]);
    expect(preflight?.flows.map((f) => f.id)).toEqual([flow.id, later.id]);
    const steps = preflight!.flows[0].steps;
    expect(steps.map((s) => s.note)).toEqual([loc('pick'), loc('pay')]);
    expect(steps[0]).toMatchObject({ screenId: screen.id, actorIds: [first.id, second.id], title: null, screen: { screenId: 'A_01', name: 'Cart' } });
    expect(steps[1]).toMatchObject({ screenId: null, title: loc('VNPay'), screen: null, actorIds: [] });
  });

  it('reports no overview and no flows for a project without them', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    await createTestDesign(screen.id);

    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.overview).toBeNull();
    expect(preflight?.flows).toEqual([]);
  });
});

describe('preflightProjectExport agent-confirmed anchors', () => {
  beforeEach(resetUnitTestDb);

  async function agentConfirmedScreen(status: string) {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status });
    const design = await createTestDesign(screen.id);
    const node = await createTestNode(screen.id, { designId: design.id, bbox: BBOX, anchorStatus: 'confirmed' });
    await withSpec(node.id);
    await prisma.node.update({ where: { id: node.id }, data: { anchorConfirmedVia: 'agent' } });
    return { project, screen };
  }

  it('draft screen reports its agent-confirmed items', async () => {
    const { project } = await agentConfirmedScreen('draft');
    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.screens[0].coverage.exportedAgentConfirmed).toBe(1);
  });

  it('approved screen contributes no agent-confirmed warning', async () => {
    const { project, screen } = await agentConfirmedScreen('review');
    const reviewer = await createTestUser({ role: 'reviewer' });
    // The fixture design has no image file: approve cannot record its baseline and says so.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await transitionScreenStatusCore(actorFor(reviewer), screen.id, 'approve', undefined);
    const logged = error.mock.calls.map((call) => call[0]);
    error.mockRestore();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^\[design-history\] no baseline for design .*: its image cannot be read$/);
    expect(result.success).toBe(true);
    const preflight = await preflightProjectExport(project.id);
    expect(preflight?.screens[0].coverage.exportedAgentConfirmed).toBe(0);
  });
});
