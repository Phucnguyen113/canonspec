import { beforeEach, describe, expect, it } from 'vitest';
import { prisma, withSharedSpecCoreBypass } from '@/lib/prisma';
import {
  countBrokenRefsOnScreen,
  findBrokenRefs,
  loadIncomingRefs,
  loadProjectSpecGraph,
  loadRefTargets,
  projectIdForRefKey,
} from '@/lib/spec-graph/load-graph';
import { createTestDesign, createTestNode, createTestProject, createTestScreen, createTestSharedSpec, createTestSpec, loc } from './support/fixtures';
import { resetUnitTestDb } from './support/reset-db';

async function seed() {
  const project = await createTestProject();
  const other = await createTestProject({ name: 'Other' });
  const screenA = await createTestScreen(project.id, { screenId: 'Ad_A' });
  const screenB = await createTestScreen(project.id, { screenId: 'Ad_B' });
  const design = await createTestDesign(screenB.id, { label: 'Popup' });
  const foreignScreen = await createTestScreen(other.id, { screenId: 'Ad_X' });
  const target = await createTestNode(screenB.id, { badgeNumber: 5, itemName: loc('Nút xác nhận') });
  const source = await createTestNode(screenA.id, { badgeNumber: 1 });
  await createTestSpec(source.id, {
    logic: { vi: `Đi tới [@B5](spec:node/${target.id}) và [@X](spec:screen/${foreignScreen.id})`, en: `Go to [@B5](spec:node/${target.id})` },
  });
  const shared = await createTestSharedSpec(project.id, { code: 'CS-01', logic: loc(`Theo [@B](spec:screen/${screenB.id})`) });
  const consumer = await createTestNode(screenA.id, { badgeNumber: 2 });
  // Linking outside shared-spec-core trips the write guard in lib/prisma.ts; the bypass is the
  // same one shared-spec-duplicates.test.ts uses to seed a consumer directly.
  await withSharedSpecCoreBypass(() =>
    prisma.spec.create({ data: { nodeId: consumer.id, required: false, logic: loc(`Theo [@B](spec:screen/${screenB.id})`) as object, sharedSpecId: shared.id } }),
  );
  return { project, screenA, screenB, design, foreignScreen, target, source, shared, consumer };
}

describe('loadProjectSpecGraph', () => {
  beforeEach(resetUnitTestDb);

  it('returns null for an unknown project', async () => {
    expect(await loadProjectSpecGraph('nope')).toBeNull();
  });

  it('builds edges from items and shared specs of one project only', async () => {
    const s = await seed();
    const loaded = await loadProjectSpecGraph(s.project.id);
    const graph = loaded!.graph;
    expect(graph.incoming(`node:${s.target.id}`).map((e) => e.from)).toEqual([`node:${s.source.id}`]);
    // Another project's screen is not in this project's data -> broken.
    expect(graph.outgoing(`node:${s.source.id}`).find((e) => e.to === `screen:${s.foreignScreen.id}`)?.broken).toBe(true);
    expect(graph.incoming(`screen:${s.screenB.id}`).map((e) => e.from)).toEqual([`shared:${s.shared.id}`]);
    expect(graph.describe(`design:${s.design.id}`, 'vi')?.label).toBe('Ad_B · Popup');
  });
});

describe('targeted loaders', () => {
  beforeEach(resetUnitTestDb);

  it('resolves only the keys asked for, within the project', async () => {
    const s = await seed();
    const targets = await loadRefTargets(s.project.id, [`node:${s.target.id}`, `screen:${s.foreignScreen.id}`, `shared:${s.shared.id}`], 'vi');
    expect(Object.keys(targets).sort()).toEqual([`node:${s.target.id}`, `shared:${s.shared.id}`].sort());
    expect(targets[`node:${s.target.id}`].label).toBe('Ad_B · #5 Nút xác nhận');
  });

  it('reports broken refs in a logic patch', async () => {
    const s = await seed();
    expect(await findBrokenRefs(s.project.id, { vi: `[@ok](spec:node/${s.target.id}) [@gone](spec:node/missing)` })).toEqual([
      { key: 'node:missing', label: 'gone' },
    ]);
  });

  it('lists incoming refs to the keys being deleted, ignoring refs from inside the deleted set', async () => {
    const s = await seed();
    const incoming = await loadIncomingRefs(s.project.id, [`node:${s.target.id}`], 'vi');
    expect(incoming.map((b) => b.from.key)).toEqual([`node:${s.source.id}`]);
    expect(await loadIncomingRefs(s.project.id, [`node:${s.target.id}`, `node:${s.source.id}`], 'vi')).toEqual([]);
  });

  it('finds the project a key belongs to', async () => {
    const s = await seed();
    expect(await projectIdForRefKey(`node:${s.target.id}`)).toBe(s.project.id);
    expect(await projectIdForRefKey(`design:${s.design.id}`)).toBe(s.project.id);
    expect(await projectIdForRefKey(`shared:${s.shared.id}`)).toBe(s.project.id);
    expect(await projectIdForRefKey('node:missing')).toBeNull();
  });

  it('counts broken refs on a screen', async () => {
    const s = await seed();
    expect(await countBrokenRefsOnScreen(s.screenA.id)).toBe(1); // the ref to another project's screen
    expect(await countBrokenRefsOnScreen(s.screenB.id)).toBe(0);
  });
});
