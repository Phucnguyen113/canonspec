import { beforeEach, describe, expect, it } from 'vitest';
import { loadFlowsPage } from '@/lib/flows/load-flows-page';
import { createTestActor, createTestFlow, createTestFlowStep, createTestOverview, createTestProject, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('loadFlowsPage', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('works for a project with no overview and no flows', async () => {
    const project = await createTestProject();
    const data = await loadFlowsPage(project.id);
    expect(data).toMatchObject({ overview: null, overviewReadiness: null, flows: [] });
  });

  it('lists flows in order with step count, actors and completeness', async () => {
    const project = await createTestProject();
    const overview = await createTestOverview(project.id);
    const admin = await createTestActor(overview.id, { name: loc('Admin') });
    const f2 = await createTestFlow(project.id, { code: 'FL-02', order: 1 });
    const f1 = await createTestFlow(project.id, { code: 'FL-01', order: 0 });
    await createTestFlowStep(f1.id, { title: loc('Email'), actorIds: [admin.id] });
    await createTestFlowStep(f1.id, { order: 1, note: {} });
    const data = (await loadFlowsPage(project.id))!;
    expect(data.flows.map((f) => f.code)).toEqual(['FL-01', 'FL-02']);
    expect(data.flows[0]).toMatchObject({ stepCount: 2, actorIds: [admin.id], completeness: { isComplete: false } });
    expect(data.flows[1].id).toBe(f2.id);
  });
});
