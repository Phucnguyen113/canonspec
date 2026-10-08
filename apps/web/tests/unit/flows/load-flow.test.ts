import { beforeEach, describe, expect, it } from 'vitest';
import { loadFlowPage } from '@/lib/flows/load-flow';
import { createTestDesign, createTestFlow, createTestFlowStep, createTestProject, createTestScreen, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('loadFlowPage', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('returns null for a flow of another project', async () => {
    const a = await createTestProject();
    const b = await createTestProject();
    const flow = await createTestFlow(b.id);
    expect(await loadFlowPage(a.id, flow.id)).toBeNull();
  });

  it('decorates steps with kind, screen and thumbnail', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'A_01', name: 'Cart' });
    const design = await createTestDesign(screen.id, { label: 'Empty cart' });
    const flow = await createTestFlow(project.id);
    await createTestFlowStep(flow.id, { order: 0, screenId: screen.id, designId: design.id });
    await createTestFlowStep(flow.id, { order: 1, title: loc('VNPay') });
    await createTestFlowStep(flow.id, { order: 2, targetLabel: 'X_09 Gone' });
    const data = (await loadFlowPage(project.id, flow.id))!;
    expect(data.flow.steps.map((s) => s.kind)).toEqual(['screen', 'external', 'broken']);
    expect(data.flow.steps[0].screen).toMatchObject({ screenId: 'A_01', name: 'Cart' });
    expect(data.flow.steps[0].thumbnail).not.toBeNull();
    expect(data.flow.steps[0].designName).toBe('Empty cart');
    expect(data.flow.steps[2].targetLabel).toBe('X_09 Gone');
    expect(data.readiness?.verdict).toBeDefined();
  });
});
