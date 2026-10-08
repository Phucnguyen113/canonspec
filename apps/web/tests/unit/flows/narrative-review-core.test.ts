import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { SUBMIT_BLOCKED_ERROR, SUBMIT_NEEDS_ACK_ERROR } from '@screen-spec/shared';
import { loadFlowReadiness, transitionFlowStatusCore, transitionOverviewStatusCore } from '@/lib/spec-write/narrative-review-core';
import { actorFor, createTestFlow, createTestFlowStep, createTestOverview, createTestProject, createTestScreen, createTestUser, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('narrative review', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('flow submit: blocked with no steps, needs-ack with an unapproved screen, then approve by a reviewer', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const reviewer = await createTestUser({ role: 'reviewer' });
    const project = await createTestProject();
    const flow = await createTestFlow(project.id);

    expect(await transitionFlowStatusCore(actorFor(editor), flow.id, 'submit')).toEqual({ success: false, error: SUBMIT_BLOCKED_ERROR });

    const screen = await createTestScreen(project.id, { status: 'draft' });
    await createTestFlowStep(flow.id, { screenId: screen.id });
    expect((await loadFlowReadiness(flow.id))?.verdict).toBe('needs-ack');
    expect(await transitionFlowStatusCore(actorFor(editor), flow.id, 'submit')).toEqual({ success: false, error: SUBMIT_NEEDS_ACK_ERROR });
    expect(await transitionFlowStatusCore(actorFor(editor), flow.id, 'submit', undefined, { acknowledgeIncomplete: true })).toMatchObject({
      success: true,
      data: { status: 'review' },
    });
    expect(await transitionFlowStatusCore(actorFor(reviewer), flow.id, 'approve')).toMatchObject({ success: true, data: { status: 'approved' } });

    const events = await prisma.narrativeReviewEvent.findMany({ where: { flowId: flow.id }, orderBy: { createdAt: 'asc' } });
    expect(events.map((e) => e.action)).toEqual(['submit', 'approve']);
  });

  it('overview submit is blocked until the body is written', async () => {
    const editor = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    await createTestOverview(project.id, { body: {} });
    expect(await transitionOverviewStatusCore(actorFor(editor), project.id, 'submit')).toEqual({ success: false, error: SUBMIT_BLOCKED_ERROR });
    await prisma.projectOverview.update({ where: { projectId: project.id }, data: { body: loc('Goal') as unknown as object } });
    expect(await transitionOverviewStatusCore(actorFor(editor), project.id, 'submit')).toMatchObject({ success: true });
  });
});
