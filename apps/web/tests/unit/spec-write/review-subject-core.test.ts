import { beforeEach, describe, expect, it } from 'vitest';
import { SUBMIT_BLOCKED_ERROR, SUBMIT_NEEDS_ACK_ERROR, type SubmitVerdict } from '@canonspec/shared';
import { transitionReviewSubject, type ReviewSubject } from '@/lib/spec-write/review-subject-core';
import { actorFor, createTestProject, createTestUser, grantProject } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

function memorySubject(projectId: string, initial: string, verdict: SubmitVerdict | null) {
  const state = { status: initial, events: [] as string[] };
  const subject: ReviewSubject = {
    projectId,
    staleMessage: 'stale!',
    logContext: 'test',
    readStatus: async () => state.status,
    readinessVerdict: async () => verdict,
    setStatus: async (_tx, from, to) => {
      if (state.status !== from) return 0;
      state.status = to;
      return 1;
    },
    recordEvent: async (_tx, actorId, action, note) => {
      state.events.push(action);
      return { id: 'e', action, note, via: 'ui', createdAt: new Date().toISOString(), actorId, actorName: null, actorGithubLogin: null };
    },
  };
  return { subject, state };
}

describe('transitionReviewSubject', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('applies the shared role table and records an event', async () => {
    const project = await createTestProject({ grantExisting: false });
    const user = await createTestUser({ grantExisting: false });
    await grantProject(user.id, project.id, ['editor']);
    const { subject, state } = memorySubject(project.id, 'draft', 'ready');

    const res = await transitionReviewSubject(actorFor(user), subject, 'submit', undefined);
    expect(res).toMatchObject({ success: true, data: { status: 'review' } });
    expect(state.events).toEqual(['submit']);

    const denied = await transitionReviewSubject(actorFor(user), subject, 'approve', undefined);
    expect(denied).toEqual({ success: false, error: 'Your role does not allow this transition.' });
  });

  it('reject requires a note', async () => {
    const project = await createTestProject({ grantExisting: false });
    const user = await createTestUser({ grantExisting: false });
    await grantProject(user.id, project.id, ['reviewer']);
    const { subject } = memorySubject(project.id, 'review', null);
    expect(await transitionReviewSubject(actorFor(user), subject, 'reject', '  ')).toEqual({ success: false, error: 'A note is required to reject.' });
  });

  it('submit is gated by the subject readiness verdict', async () => {
    const project = await createTestProject({ grantExisting: false });
    const user = await createTestUser({ grantExisting: false });
    await grantProject(user.id, project.id, ['editor']);

    const blocked = memorySubject(project.id, 'draft', 'blocked');
    expect(await transitionReviewSubject(actorFor(user), blocked.subject, 'submit', undefined)).toEqual({ success: false, error: SUBMIT_BLOCKED_ERROR });

    const ack = memorySubject(project.id, 'draft', 'needs-ack');
    expect(await transitionReviewSubject(actorFor(user), ack.subject, 'submit', undefined)).toEqual({ success: false, error: SUBMIT_NEEDS_ACK_ERROR });
    expect(await transitionReviewSubject(actorFor(user), ack.subject, 'submit', undefined, { acknowledgeIncomplete: true })).toMatchObject({ success: true });
  });

  it('a status that moved underneath reports the subject stale message', async () => {
    const project = await createTestProject({ grantExisting: false });
    const user = await createTestUser({ grantExisting: false });
    await grantProject(user.id, project.id, ['reviewer']);
    const { subject } = memorySubject(project.id, 'draft', null); // approve expects 'review'
    expect(await transitionReviewSubject(actorFor(user), subject, 'approve', undefined)).toEqual({ success: false, error: 'stale!' });
  });
});
