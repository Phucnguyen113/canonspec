import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createTestActor, createTestFlow, createTestFlowStep, createTestOverview, createTestProject, createTestScreen, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('flow schema', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('deleting a screen leaves its step behind with screenId null (broken), keeping targetLabel', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { screenId: 'A_01', name: 'Cart' });
    const flow = await createTestFlow(project.id);
    const step = await createTestFlowStep(flow.id, { screenId: screen.id, targetLabel: 'A_01 Cart' });

    await prisma.screen.delete({ where: { id: screen.id } });

    const after = await prisma.flowStep.findUniqueOrThrow({ where: { id: step.id } });
    expect(after.screenId).toBeNull();
    expect(after.targetLabel).toBe('A_01 Cart');
  });

  // The FK cascades on purpose: a RESTRICT on FlowStepActor.actor made deleting a project (or its
  // overview) fail as soon as any step had a user, because Postgres checks RESTRICT immediately,
  // mid-cascade. Refusing to delete a used actor is deleteActorCore's job (overview-core.test.ts).
  it('deleting a project whose steps have users succeeds and removes everything', async () => {
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const overview = await createTestOverview(project.id);
    const a = await createTestActor(overview.id);
    const b = await createTestActor(overview.id, { order: 1 });
    const flow = await createTestFlow(project.id);
    await createTestFlowStep(flow.id, { screenId: screen.id, actorIds: [a.id, b.id] });
    await createTestFlowStep(flow.id, { order: 1, title: { vi: 'x' }, actorIds: [b.id] });

    await prisma.project.delete({ where: { id: project.id } });

    expect(await prisma.flowStepActor.count()).toBe(0);
    expect(await prisma.flowStep.count()).toBe(0);
    expect(await prisma.flow.count()).toBe(0);
    expect(await prisma.actor.count()).toBe(0);
    expect(await prisma.projectOverview.count()).toBe(0);
  });

  it('deleting an overview whose actors are used by steps succeeds and unlinks the steps', async () => {
    const project = await createTestProject();
    const overview = await createTestOverview(project.id);
    const actor = await createTestActor(overview.id);
    const flow = await createTestFlow(project.id);
    const step = await createTestFlowStep(flow.id, { actorIds: [actor.id] });

    await prisma.projectOverview.delete({ where: { id: overview.id } });

    expect(await prisma.flowStepActor.count()).toBe(0);
    expect(await prisma.flowStep.findUnique({ where: { id: step.id } })).not.toBeNull();
  });

  it('a step holds each actor once; deleting the step drops its actor links, not the actors', async () => {
    const project = await createTestProject();
    const overview = await createTestOverview(project.id);
    const a = await createTestActor(overview.id);
    const b = await createTestActor(overview.id, { order: 1 });
    const flow = await createTestFlow(project.id);
    const step = await createTestFlowStep(flow.id, { actorIds: [a.id, b.id] });

    await expect(prisma.flowStepActor.create({ data: { stepId: step.id, actorId: a.id } })).rejects.toThrow();
    await prisma.flowStep.delete({ where: { id: step.id } });
    expect(await prisma.flowStepActor.count()).toBe(0);
    expect(await prisma.actor.count()).toBe(2);
  });

  it('a review event must name exactly one subject', async () => {
    const user = await createTestUser();
    const project = await createTestProject();
    const overview = await createTestOverview(project.id);
    const flow = await createTestFlow(project.id);

    await expect(
      prisma.narrativeReviewEvent.create({ data: { flowId: flow.id, overviewId: overview.id, actorId: user.id, action: 'submit' } }),
    ).rejects.toThrow();
    await expect(prisma.narrativeReviewEvent.create({ data: { actorId: user.id, action: 'submit' } })).rejects.toThrow();
    await expect(prisma.narrativeReviewEvent.create({ data: { flowId: flow.id, actorId: user.id, action: 'submit' } })).resolves.toBeTruthy();
  });

  it('flow codes are unique per project only', async () => {
    const a = await createTestProject();
    const b = await createTestProject();
    await createTestFlow(a.id, { code: 'FL-01' });
    await expect(createTestFlow(a.id, { code: 'FL-01' })).rejects.toThrow();
    await expect(createTestFlow(b.id, { code: 'FL-01' })).resolves.toBeTruthy();
  });
});
