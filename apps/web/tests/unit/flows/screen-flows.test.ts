import { beforeEach, describe, expect, it } from 'vitest';
import { loadScreenFlows } from '@/lib/flows/screen-flows';
import { createTestFlow, createTestFlowStep, createTestProject, createTestScreen, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('loadScreenFlows', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('no flows: empty entries, no focus', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    expect(await loadScreenFlows(screen.id)).toEqual({ entries: [], focused: null });
  });

  it('lists every flow containing the screen with its position; focus picks the requested occurrence', async () => {
    const project = await createTestProject();
    const a = await createTestScreen(project.id, { screenId: 'A' });
    const b = await createTestScreen(project.id, { screenId: 'B', name: 'Pay' });
    const flow = await createTestFlow(project.id, { code: 'FL-01' });
    await createTestFlowStep(flow.id, { order: 0, screenId: a.id });
    await createTestFlowStep(flow.id, { order: 1, title: loc('Gateway') });
    await createTestFlowStep(flow.id, { order: 2, screenId: b.id });
    const last = await createTestFlowStep(flow.id, { order: 3, screenId: a.id });

    const plain = await loadScreenFlows(a.id);
    expect(plain.entries).toHaveLength(1);
    expect(plain.entries[0].position.index).toBe(0);
    expect(plain.focused).toBeNull();

    const focused = await loadScreenFlows(a.id, { flowId: flow.id, stepId: last.id });
    expect(focused.focused?.position.index).toBe(3);
    expect(focused.focused?.position.prevScreen?.screenCode).toBe('B');
    expect(focused.focused?.position.prevScreen?.screenName).toBe('Pay');

    const other = await createTestFlow(project.id);
    expect((await loadScreenFlows(a.id, { flowId: other.id })).focused).toBeNull();
  });

  it('an external step that still carries the screen id is not membership', async () => {
    const project = await createTestProject();
    const a = await createTestScreen(project.id, { screenId: 'A' });
    const flow = await createTestFlow(project.id);
    await createTestFlowStep(flow.id, { order: 0, screenId: a.id, title: loc('Off screen') });
    expect(await loadScreenFlows(a.id, { flowId: flow.id })).toEqual({ entries: [], focused: null });
  });
});
