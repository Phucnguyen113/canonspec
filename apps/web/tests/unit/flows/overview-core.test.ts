import { beforeEach, describe, expect, it } from 'vitest';
import { NARRATIVE_LOCKED_MESSAGE } from '@/lib/spec-write/narrative-lock';
import { createActorCore, deleteActorCore, ensureOverviewCore, moveActorCore, updateActorCore, updateOverviewCore } from '@/lib/spec-write/overview-core';
import { actorFor, createTestFlow, createTestFlowStep, createTestProject, createTestUser, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';
import { prisma } from '@/lib/prisma';
import { parseActorInUse } from '@/lib/flows/actor-in-use';

describe('overview-core', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('ensureOverviewCore is idempotent', async () => {
    const actor = actorFor(await createTestUser());
    const project = await createTestProject();
    const a = await ensureOverviewCore(actor, { projectId: project.id });
    const b = await ensureOverviewCore(actor, { projectId: project.id });
    expect(a.success && b.success && a.data.id === b.data.id).toBe(true);
  });

  it('creates, reorders actors and writes the body', async () => {
    const actor = actorFor(await createTestUser());
    const project = await createTestProject();
    await createActorCore(actor, { projectId: project.id, name: loc('Customer') });
    const r = await createActorCore(actor, { projectId: project.id, name: loc('Admin') });
    const admin = r.success ? r.data.actors[1] : undefined;
    expect(r.success && r.data.createdActorId).toBe(admin!.id);
    const moved = await moveActorCore(actor, { projectId: project.id, actorId: admin!.id, direction: 'up' });
    expect(moved.success && moved.data.actors.map((a) => a.name.vi)).toEqual(['Admin', 'Customer']);
    const body = await updateOverviewCore(actor, { projectId: project.id, body: { vi: '  Mục tiêu  ' } });
    expect(body.success && body.data.body.vi).toBe('Mục tiêu');
  });

  it('refuses deleting an actor used by a step, with the count', async () => {
    const actor = actorFor(await createTestUser());
    const project = await createTestProject();
    const r = await createActorCore(actor, { projectId: project.id, name: loc('Customer') });
    const actorId = r.success ? r.data.actors[0].id : '';
    const flow = await createTestFlow(project.id);
    await createTestFlowStep(flow.id, { actorIds: [actorId] });
    await createTestFlowStep(flow.id, { actorIds: [actorId], order: 1 });
    const refused = await deleteActorCore(actor, { projectId: project.id, actorId });
    expect(refused).toEqual({ success: false, error: 'Actor is used by 2 step(s)' });
    // The overview editor turns exactly this refusal into its translated toast.
    expect(!refused.success && parseActorInUse(refused.error)).toBe(2);
    expect(parseActorInUse('Not found')).toBeNull();
  });

  it('refuses deleting an actor that shares a step with another actor, counting each step once', async () => {
    const actor = actorFor(await createTestUser());
    const project = await createTestProject();
    await createActorCore(actor, { projectId: project.id, name: loc('Candidate') });
    const r = await createActorCore(actor, { projectId: project.id, name: loc('HR') });
    const [candidate, hr] = r.success ? r.data.actors.map((a) => a.id) : [];
    const flow = await createTestFlow(project.id);
    await createTestFlowStep(flow.id, { actorIds: [candidate, hr] });
    await createTestFlowStep(flow.id, { actorIds: [hr], order: 1 });
    expect(await deleteActorCore(actor, { projectId: project.id, actorId: candidate })).toEqual({ success: false, error: 'Actor is used by 1 step(s)' });
    expect(await deleteActorCore(actor, { projectId: project.id, actorId: hr })).toEqual({ success: false, error: 'Actor is used by 2 step(s)' });
    expect(await prisma.actor.count()).toBe(2);
    expect(await prisma.flowStepActor.count()).toBe(3);
  });

  it('an approved overview locks the body and every actor write', async () => {
    const actor = actorFor(await createTestUser());
    const project = await createTestProject();
    const r = await createActorCore(actor, { projectId: project.id, name: loc('Customer') });
    const actorId = r.success ? r.data.actors[0].id : '';
    await prisma.projectOverview.update({ where: { projectId: project.id }, data: { status: 'approved' } });
    const locked = { success: false, error: NARRATIVE_LOCKED_MESSAGE };
    expect(await updateOverviewCore(actor, { projectId: project.id, body: loc('x') })).toEqual(locked);
    expect(await createActorCore(actor, { projectId: project.id, name: loc('x') })).toEqual(locked);
    expect(await deleteActorCore(actor, { projectId: project.id, actorId })).toEqual(locked);
    expect(await updateActorCore(actor, { projectId: project.id, actorId, name: loc('y') })).toEqual(locked);
    expect(await moveActorCore(actor, { projectId: project.id, actorId, direction: 'down' })).toEqual(locked);
  });

  it('updateActorCore changes a name', async () => {
    const actor = actorFor(await createTestUser());
    const project = await createTestProject();
    const r = await createActorCore(actor, { projectId: project.id, name: loc('Customer') });
    const actorId = r.success ? r.data.actors[0].id : '';
    const u = await updateActorCore(actor, { projectId: project.id, actorId, name: loc('Buyer') });
    expect(u.success && u.data.actors[0].name.vi).toBe('Buyer');
  });
});
