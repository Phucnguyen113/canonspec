import { beforeEach, describe, expect, it } from 'vitest';
import { loadGuide } from '@/lib/flows/load-guide';
import { createTestActor, createTestFlow, createTestFlowStep, createTestOverview, createTestProject, createTestScreen } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('loadGuide', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('unknown project: null', async () => {
    expect(await loadGuide('nope')).toBeNull();
  });

  it('empty project: no overview, no flows, every screen listed as not in a flow', async () => {
    const project = await createTestProject();
    await createTestScreen(project.id, { screenId: 'B_01' });
    await createTestScreen(project.id, { screenId: 'A_01' });
    const g = (await loadGuide(project.id))!;
    expect(g.overview).toBeNull();
    expect(g.flows).toEqual([]);
    expect(g.screensWithoutFlow.map((s) => s.screenId)).toEqual(['A_01', 'B_01']);
  });

  it('flows carry their derived actors; screens in a flow are not listed', async () => {
    const project = await createTestProject();
    const overview = await createTestOverview(project.id);
    const admin = await createTestActor(overview.id);
    const s1 = await createTestScreen(project.id, { screenId: 'A_01' });
    await createTestScreen(project.id, { screenId: 'A_02' });
    const flow = await createTestFlow(project.id);
    await createTestFlowStep(flow.id, { screenId: s1.id, actorIds: [admin.id] });
    const g = (await loadGuide(project.id))!;
    expect(g.overview?.actors.map((a) => a.id)).toEqual([admin.id]);
    expect(g.flows[0].actorIds).toEqual([admin.id]);
    expect(g.flows[0].stepCount).toBe(1);
    expect(g.screensWithoutFlow.map((s) => s.screenId)).toEqual(['A_02']);
  });

  it('a step with two actors puts the flow under either actor in the guide filter', async () => {
    const project = await createTestProject();
    const overview = await createTestOverview(project.id);
    const candidate = await createTestActor(overview.id);
    const hr = await createTestActor(overview.id, { order: 1 });
    const other = await createTestActor(overview.id, { order: 2 });
    const flow = await createTestFlow(project.id);
    await createTestFlowStep(flow.id, { title: { vi: 'Phỏng vấn' }, actorIds: [hr.id, candidate.id] });
    const g = (await loadGuide(project.id))!;
    expect(g.flows[0].actorIds).toEqual([candidate.id, hr.id]);
    // GuideFlowFilter keeps a flow when its actorIds include the selected chip.
    const shownFor = (actorId: string) => g.flows.filter((f) => f.actorIds.includes(actorId)).map((f) => f.id);
    expect(shownFor(candidate.id)).toEqual([flow.id]);
    expect(shownFor(hr.id)).toEqual([flow.id]);
    expect(shownFor(other.id)).toEqual([]);
  });
});
