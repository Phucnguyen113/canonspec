import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { NOT_FOUND_ERROR } from '@/lib/spec-write/errors';
import { NARRATIVE_LOCKED_MESSAGE } from '@/lib/spec-write/narrative-lock';
import {
  addFlowStepCore,
  createFlowCore,
  deleteFlowCore,
  deleteFlowStepCore,
  moveFlowCore,
  moveFlowStepCore,
  setFlowStepsCore,
  unlistedStepsMessage,
  updateFlowCore,
  type FlowStepSync,
  updateFlowStepCore,
} from '@/lib/spec-write/flows-core';
import { actorFor, createTestActor, createTestDesign, createTestFlow, createTestFlowStep, createTestOverview, createTestProject, createTestScreen, createTestUser, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function setup() {
  const user = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { screenId: 'A_01', name: 'Cart' });
  return { actor: actorFor(user), project, screen };
}

describe('flows-core', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('createFlowCore allocates FL-01, FL-02 and appends order', async () => {
    const { actor, project } = await setup();
    const a = await createFlowCore(actor, { projectId: project.id, name: loc('Order') });
    const b = await createFlowCore(actor, { projectId: project.id, name: loc('Refund') });
    expect(a).toMatchObject({ success: true, data: { code: 'FL-01', order: 0 } });
    expect(b).toMatchObject({ success: true, data: { code: 'FL-02', order: 1 } });
  });

  it('createFlowCore requires a primary-language name', async () => {
    const { actor, project } = await setup();
    const r = await createFlowCore(actor, { projectId: project.id, name: { en: 'Only English' } });
    expect(r.success).toBe(false);
  });

  it('adds a screen step with targetLabel, and an external step', async () => {
    const { actor, project, screen } = await setup();
    const flow = await createTestFlow(project.id);
    const s1 = await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'screen', screenId: screen.id } });
    const s2 = await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'external', title: loc('VNPay') } });
    expect(s2.success && s2.data.steps.map((s) => [s.order, s.screenId, s.targetLabel, s.title?.vi ?? null])).toEqual([
      [0, screen.id, 'A_01 Cart', null],
      [1, null, null, 'VNPay'],
    ]);
    expect(s1.success).toBe(true);
  });

  it('refuses a screen, design or actor from another project, and a design of another screen', async () => {
    const { actor, project, screen } = await setup();
    const other = await createTestProject();
    const otherScreen = await createTestScreen(other.id);
    const flow = await createTestFlow(project.id);
    expect(await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'screen', screenId: otherScreen.id } })).toEqual({ success: false, error: NOT_FOUND_ERROR });

    const screenB = await createTestScreen(project.id);
    const designOfB = await createTestDesign(screenB.id);
    const r = await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'screen', screenId: screen.id, designId: designOfB.id } });
    expect(r).toEqual({ success: false, error: 'Design does not belong to that screen' });

    const otherOverview = await createTestOverview(other.id);
    const foreignActor = await createTestActor(otherOverview.id);
    expect(
      await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'external', title: loc('x') }, actorIds: [foreignActor.id] }),
    ).toEqual({ success: false, error: NOT_FOUND_ERROR });
    expect(await prisma.flowStep.count()).toBe(0);
  });

  it('a step takes several actors, deduplicated, listed in the overview’s actor order', async () => {
    const { actor, project } = await setup();
    const overview = await createTestOverview(project.id);
    const candidate = await createTestActor(overview.id);
    const hr = await createTestActor(overview.id, { order: 1 });
    const flow = await createTestFlow(project.id);
    const r = await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'external', title: loc('Interview') }, actorIds: [hr.id, candidate.id, hr.id] });
    expect(r.success && r.data.steps[0].actorIds).toEqual([candidate.id, hr.id]);
    expect(await prisma.flowStepActor.count()).toBe(2);
  });

  it('updateFlowStepCore replaces the whole actor set; omitting actorIds leaves it alone', async () => {
    const { actor, project } = await setup();
    const overview = await createTestOverview(project.id);
    const a = await createTestActor(overview.id);
    const b = await createTestActor(overview.id, { order: 1 });
    const c = await createTestActor(overview.id, { order: 2 });
    const flow = await createTestFlow(project.id);
    const step = await createTestFlowStep(flow.id, { actorIds: [a.id, b.id] });

    const replaced = await updateFlowStepCore(actor, { flowId: flow.id, stepId: step.id, actorIds: [c.id, b.id] });
    expect(replaced.success && replaced.data.steps[0].actorIds).toEqual([b.id, c.id]);

    const noteOnly = await updateFlowStepCore(actor, { flowId: flow.id, stepId: step.id, note: loc('n') });
    expect(noteOnly.success && noteOnly.data.steps[0].actorIds).toEqual([b.id, c.id]);

    const cleared = await updateFlowStepCore(actor, { flowId: flow.id, stepId: step.id, actorIds: [] });
    expect(cleared.success && cleared.data.steps[0].actorIds).toEqual([]);
    expect(await prisma.flowStepActor.count()).toBe(0);
  });

  it('a foreign actor anywhere in the set refuses the whole update and writes nothing', async () => {
    const { actor, project } = await setup();
    const overview = await createTestOverview(project.id);
    const a = await createTestActor(overview.id);
    const b = await createTestActor(overview.id, { order: 1 });
    const other = await createTestProject();
    const foreign = await createTestActor((await createTestOverview(other.id)).id);
    const flow = await createTestFlow(project.id);
    const step = await createTestFlowStep(flow.id, { actorIds: [a.id], note: loc('before') });

    const r = await updateFlowStepCore(actor, { flowId: flow.id, stepId: step.id, actorIds: [b.id, foreign.id], note: loc('after') });
    expect(r).toEqual({ success: false, error: NOT_FOUND_ERROR });
    const links = await prisma.flowStepActor.findMany({ where: { stepId: step.id } });
    expect(links.map((l) => l.actorId)).toEqual([a.id]);
    expect((await prisma.flowStep.findUniqueOrThrow({ where: { id: step.id } })).note).toEqual(loc('before'));
  });

  it('refuses a step id that belongs to another flow', async () => {
    const { actor, project } = await setup();
    const f1 = await createTestFlow(project.id);
    const f2 = await createTestFlow(project.id);
    const added = await addFlowStepCore(actor, { flowId: f2.id, target: { kind: 'external', title: loc('x') } });
    const stepId = added.success ? added.data.steps[0].id : '';
    expect(await deleteFlowStepCore(actor, { flowId: f1.id, stepId })).toEqual({ success: false, error: NOT_FOUND_ERROR });
  });

  it('moves steps up and down and switches a step between screen and external', async () => {
    const { actor, project, screen } = await setup();
    const flow = await createTestFlow(project.id);
    await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'external', title: loc('A') } });
    const r = await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'external', title: loc('B') } });
    const [a, b] = r.success ? r.data.steps : [];
    const moved = await moveFlowStepCore(actor, { flowId: flow.id, stepId: b.id, direction: 'up' });
    expect(moved.success && moved.data.steps.map((s) => s.id)).toEqual([b.id, a.id]);

    const switched = await updateFlowStepCore(actor, { flowId: flow.id, stepId: a.id, target: { kind: 'screen', screenId: screen.id } });
    const step = switched.success ? switched.data.steps.find((s) => s.id === a.id) : undefined;
    expect(step).toMatchObject({ screenId: screen.id, title: null, targetLabel: 'A_01 Cart' });
  });

  it('saving a screen step without a new target refreshes targetLabel to the screen’s current label', async () => {
    const { actor, project, screen } = await setup();
    const flow = await createTestFlow(project.id);
    const added = await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'screen', screenId: screen.id } });
    const stepId = added.success ? added.data.steps[0].id : '';
    await prisma.screen.update({ where: { id: screen.id }, data: { name: 'Basket' } });

    const saved = await updateFlowStepCore(actor, { flowId: flow.id, stepId, note: loc('note only') });
    expect(saved.success && saved.data.steps[0]).toMatchObject({ screenId: screen.id, targetLabel: 'A_01 Basket', note: loc('note only') });
  });

  it('every content write on an approved flow is refused; reordering flows is not', async () => {
    const { actor, project } = await setup();
    const flow = await createTestFlow(project.id, { order: 0 });
    const other = await createTestFlow(project.id, { order: 1 });
    const step = await createTestFlowStep(flow.id, {});
    await prisma.flow.update({ where: { id: flow.id }, data: { status: 'approved' } });
    const locked = { success: false, error: NARRATIVE_LOCKED_MESSAGE };
    expect(await updateFlowCore(actor, { flowId: flow.id, name: loc('x') })).toEqual(locked);
    expect(await addFlowStepCore(actor, { flowId: flow.id, target: { kind: 'external', title: loc('x') } })).toEqual(locked);
    expect(await updateFlowStepCore(actor, { flowId: flow.id, stepId: step.id, note: loc('x') })).toEqual(locked);
    expect(await moveFlowStepCore(actor, { flowId: flow.id, stepId: step.id, direction: 'down' })).toEqual(locked);
    expect(await deleteFlowStepCore(actor, { flowId: flow.id, stepId: step.id })).toEqual(locked);
    expect(await deleteFlowCore(actor, { flowId: flow.id })).toEqual(locked);
    expect(await moveFlowCore(actor, { flowId: flow.id, direction: 'down' })).toMatchObject({ success: true });
    const ordered = await prisma.flow.findMany({ where: { projectId: project.id }, orderBy: { order: 'asc' } });
    expect(ordered.map((f) => f.id)).toEqual([other.id, flow.id]);
  });
  describe('setFlowStepsCore', () => {
    it('new steps are created in input order and steps in deleteStepIds are deleted', async () => {
      const { actor, project, screen } = await setup();
      const flow = await createTestFlow(project.id);
      const old = await createTestFlowStep(flow.id, { title: loc('Old'), note: loc('old') });
      const design = await createTestDesign(screen.id);
      const r = await setFlowStepsCore(actor, {
        flowId: flow.id,
        steps: [
          { target: { kind: 'external' }, title: loc('Email'), note: loc('first') },
          { target: { kind: 'screen', screenId: screen.id, designId: design.id }, note: loc('second') },
          { target: { kind: 'screen', screenId: screen.id } },
        ],
        deleteStepIds: [old.id],
      });
      expect(r.success).toBe(true);
      const steps = r.success ? r.data.steps : [];
      expect(steps.map((s) => [s.order, s.screenId, s.designId, s.targetLabel, s.title?.vi ?? null, s.note.vi ?? null])).toEqual([
        [0, null, null, null, 'Email', 'first'],
        [1, screen.id, design.id, 'A_01 Cart', null, 'second'],
        [2, screen.id, null, 'A_01 Cart', null, null],
      ]);
      expect(await prisma.flowStep.findUnique({ where: { id: old.id } })).toBeNull();
      expect(await prisma.flowStep.count()).toBe(3);
    });

    it('an empty list does not clear a non-empty flow; naming every step in deleteStepIds does', async () => {
      const { actor, project } = await setup();
      const flow = await createTestFlow(project.id);
      const a = await createTestFlowStep(flow.id, { title: loc('x') });
      const b = await createTestFlowStep(flow.id, { order: 1, title: loc('y') });
      expect(await setFlowStepsCore(actor, { flowId: flow.id, steps: [] })).toEqual({ success: false, error: unlistedStepsMessage([a.id, b.id]) });
      expect(await prisma.flowStep.count({ where: { flowId: flow.id } })).toBe(2);

      const r = await setFlowStepsCore(actor, { flowId: flow.id, steps: [], deleteStepIds: [a.id, b.id] });
      expect(r.success && r.data.steps).toEqual([]);
    });

    it('a step that is neither listed nor in deleteStepIds refuses the whole call and writes nothing', async () => {
      const { actor, project } = await setup();
      const flow = await createTestFlow(project.id);
      // e.g. a person added this step after the agent read the flow with get_flow
      const kept = await createTestFlowStep(flow.id, { title: loc('Kept'), note: loc('before') });
      const added = await createTestFlowStep(flow.id, { order: 1, title: loc('Added by a person') });
      const r = await setFlowStepsCore(actor, {
        flowId: flow.id,
        steps: [{ stepId: kept.id, note: loc('after') }, { target: { kind: 'external' }, title: loc('New') }],
      });
      expect(r).toEqual({ success: false, error: unlistedStepsMessage([added.id]) });
      expect(unlistedStepsMessage([added.id])).toContain(added.id);
      const steps = await prisma.flowStep.findMany({ where: { flowId: flow.id }, orderBy: { order: 'asc' } });
      expect(steps.map((s) => [s.id, s.note])).toEqual([
        [kept.id, loc('before')],
        [added.id, loc('Note')],
      ]);
    });

    it('deleteStepIds must name steps of this flow, never one that is also listed', async () => {
      const { actor, project } = await setup();
      const flow = await createTestFlow(project.id);
      const otherFlow = await createTestFlow(project.id, { code: 'FL-02' });
      const step = await createTestFlowStep(flow.id, { title: loc('Mine') });
      const foreign = await createTestFlowStep(otherFlow.id, { title: loc('Elsewhere') });

      expect(await setFlowStepsCore(actor, { flowId: flow.id, steps: [{ stepId: step.id }], deleteStepIds: [foreign.id] })).toEqual({
        success: false,
        error: NOT_FOUND_ERROR,
      });
      expect(await setFlowStepsCore(actor, { flowId: flow.id, steps: [{ stepId: step.id }], deleteStepIds: ['nope'] })).toEqual({
        success: false,
        error: NOT_FOUND_ERROR,
      });
      expect(await setFlowStepsCore(actor, { flowId: flow.id, steps: [{ stepId: step.id }], deleteStepIds: [step.id] })).toEqual({
        success: false,
        error: 'A step is both listed and in deleteStepIds',
      });
      expect(await prisma.flowStep.count()).toBe(2);
    });

    it('persists several users on a new step, deduplicated', async () => {
      const { actor, project } = await setup();
      const overview = await createTestOverview(project.id);
      const candidate = await createTestActor(overview.id);
      const hr = await createTestActor(overview.id, { order: 1 });
      const flow = await createTestFlow(project.id);
      const r = await setFlowStepsCore(actor, {
        flowId: flow.id,
        steps: [
          { target: { kind: 'external' }, title: loc('Interview'), actorIds: [hr.id, candidate.id, hr.id] },
          { target: { kind: 'external' }, title: loc('Offer'), actorIds: [hr.id] },
        ],
      });
      expect(r.success && r.data.steps.map((s) => s.actorIds)).toEqual([[candidate.id, hr.id], [hr.id]]);
      expect(await prisma.flowStepActor.count()).toBe(3);
    });

    it('updates listed steps in place: reorders, merges title/note per language, keeps users when actorIds is omitted', async () => {
      const { actor, project, screen } = await setup();
      const overview = await createTestOverview(project.id);
      const hr = await createTestActor(overview.id);
      const flow = await createTestFlow(project.id);
      const a = await createTestFlowStep(flow.id, { order: 0, screenId: screen.id, targetLabel: 'stale', actorIds: [hr.id], note: { vi: 'A vi', en: 'A en' } });
      const b = await createTestFlowStep(flow.id, { order: 1, title: { vi: 'B vi', en: 'B en' }, actorIds: [hr.id], note: { vi: 'b vi', en: 'b en' } });

      const r = await setFlowStepsCore(actor, {
        flowId: flow.id,
        steps: [
          { stepId: b.id, title: { vi: 'B vi 2' }, note: { vi: 'b vi 2' }, actorIds: [] },
          { stepId: a.id, note: { vi: 'A vi 2' } },
        ],
      });
      expect(r.success).toBe(true);
      const steps = r.success ? r.data.steps : [];
      expect(steps.map((s) => [s.id, s.order, s.title, s.note, s.actorIds])).toEqual([
        [b.id, 0, { vi: 'B vi 2', en: 'B en' }, { vi: 'b vi 2', en: 'b en' }, []],
        [a.id, 1, null, { vi: 'A vi 2', en: 'A en' }, [hr.id]],
      ]);
      // A screen step saved without a new target gets its label refreshed, as in updateFlowStepCore.
      expect(steps[1]).toMatchObject({ screenId: screen.id, targetLabel: 'A_01 Cart' });
    });

    it('switches a listed step between screen and external', async () => {
      const { actor, project, screen } = await setup();
      const flow = await createTestFlow(project.id);
      const a = await createTestFlowStep(flow.id, { title: loc('Email') });
      const b = await createTestFlowStep(flow.id, { order: 1, screenId: screen.id, targetLabel: 'A_01 Cart' });
      const r = await setFlowStepsCore(actor, {
        flowId: flow.id,
        steps: [
          { stepId: a.id, target: { kind: 'screen', screenId: screen.id } },
          { stepId: b.id, target: { kind: 'external' }, title: loc('Payment gateway') },
        ],
      });
      expect(r.success && r.data.steps.map((s) => [s.screenId, s.title?.vi ?? null, s.targetLabel])).toEqual([
        [screen.id, null, 'A_01 Cart'],
        [null, 'Payment gateway', null],
      ]);
    });

    it('keeps a broken step listed by stepId alone', async () => {
      const { actor, project } = await setup();
      const flow = await createTestFlow(project.id);
      const broken = await createTestFlowStep(flow.id, { targetLabel: 'OLD_01 Gone', note: { vi: 'giữ', en: 'keep' } });
      const r = await setFlowStepsCore(actor, {
        flowId: flow.id,
        steps: [{ target: { kind: 'external' }, title: loc('First') }, { stepId: broken.id }],
      });
      expect(r.success && r.data.steps.map((s) => [s.id === broken.id, s.screenId, s.title, s.targetLabel, s.note])).toEqual([
        [false, null, loc('First'), null, {}],
        [true, null, null, 'OLD_01 Gone', { vi: 'giữ', en: 'keep' }],
      ]);
    });

    it('a broken step left out is refused like any other; deleteStepIds removes it', async () => {
      const { actor, project } = await setup();
      const flow = await createTestFlow(project.id);
      const broken = await createTestFlowStep(flow.id, { targetLabel: 'OLD_01 Gone' });
      const kept = await createTestFlowStep(flow.id, { order: 1, title: loc('Kept') });
      const refused = await setFlowStepsCore(actor, { flowId: flow.id, steps: [{ stepId: kept.id }] });
      expect(refused).toEqual({ success: false, error: unlistedStepsMessage([broken.id]) });
      expect(await prisma.flowStep.count({ where: { flowId: flow.id } })).toBe(2);

      const allowed = await setFlowStepsCore(actor, { flowId: flow.id, steps: [{ stepId: kept.id }], deleteStepIds: [broken.id] });
      expect(allowed.success && allowed.data.steps.map((s) => [s.id, s.order])).toEqual([[kept.id, 0]]);
      expect(await prisma.flowStep.findUnique({ where: { id: broken.id } })).toBeNull();
    });

    it('re-sending the same screen without designId keeps the chosen design; null clears it; a new screen starts without one', async () => {
      const { actor, project, screen } = await setup();
      const design = await createTestDesign(screen.id);
      const screenB = await createTestScreen(project.id, { screenId: 'B_01', name: 'Pay' });
      const flow = await createTestFlow(project.id);
      const a = await createTestFlowStep(flow.id, { screenId: screen.id, designId: design.id, targetLabel: 'A_01 Cart' });
      const b = await createTestFlowStep(flow.id, { order: 1, screenId: screen.id, designId: design.id, targetLabel: 'A_01 Cart' });
      const c = await createTestFlowStep(flow.id, { order: 2, screenId: screen.id, designId: design.id, targetLabel: 'A_01 Cart' });

      const r = await setFlowStepsCore(actor, {
        flowId: flow.id,
        steps: [
          { stepId: a.id, target: { kind: 'screen', screenId: screen.id } },
          { stepId: b.id, target: { kind: 'screen', screenId: screen.id, designId: null } },
          { stepId: c.id, target: { kind: 'screen', screenId: screenB.id } },
        ],
      });
      expect(r.success && r.data.steps.map((s) => [s.id, s.screenId, s.designId])).toEqual([
        [a.id, screen.id, design.id],
        [b.id, screen.id, null],
        [c.id, screenB.id, null],
      ]);
    });

    it('is refused on an approved flow and leaves the steps alone', async () => {
      const { actor, project } = await setup();
      const flow = await createTestFlow(project.id, { status: 'approved' });
      const step = await createTestFlowStep(flow.id, { note: loc('kept') });
      const r = await setFlowStepsCore(actor, { flowId: flow.id, steps: [{ target: { kind: 'external' }, title: loc('x') }] });
      expect(r).toEqual({ success: false, error: NARRATIVE_LOCKED_MESSAGE });
      expect((await prisma.flowStep.findMany({ where: { flowId: flow.id } })).map((s) => s.id)).toEqual([step.id]);
    });

    it('a bad step anywhere refuses the whole list and writes nothing', async () => {
      const { actor, project, screen } = await setup();
      const other = await createTestProject();
      const otherScreen = await createTestScreen(other.id);
      const foreignActor = await createTestActor((await createTestOverview(other.id)).id);
      const designOfOther = await createTestDesign((await createTestScreen(project.id)).id);
      const flow = await createTestFlow(project.id);
      const otherFlow = await createTestFlow(project.id, { code: 'FL-02' });
      const stepOfOtherFlow = await createTestFlowStep(otherFlow.id, { title: loc('elsewhere') });
      const overview = await createTestOverview(project.id);
      const own = await createTestActor(overview.id);
      const kept = await createTestFlowStep(flow.id, { title: loc('Kept'), actorIds: [own.id], note: loc('kept') });
      // The first entry would rewrite the kept step -- it must not survive a refusal later in the list.
      const edit = { stepId: kept.id, note: { vi: 'changed' } };

      const cases: [FlowStepSync, string][] = [
        [{ target: { kind: 'screen', screenId: otherScreen.id } }, NOT_FOUND_ERROR],
        [{ target: { kind: 'external' }, title: loc('x'), actorIds: [own.id, foreignActor.id] }, NOT_FOUND_ERROR],
        [{ target: { kind: 'screen', screenId: screen.id, designId: designOfOther.id } }, 'Design does not belong to that screen'],
        [{ stepId: stepOfOtherFlow.id }, NOT_FOUND_ERROR],
        [{ stepId: kept.id }, 'A step is listed twice'],
        [{ target: { kind: 'external' }, title: { en: 'English only' } }, 'An off-screen step needs a title in Tiếng Việt'],
        [{ note: loc('no kind') }, 'A new step needs a kind: screen or external'],
        [{ target: { kind: 'screen', screenId: screen.id }, title: loc('t') }, 'Only an off-screen step has a title'],
      ];
      for (const [bad, error] of cases) {
        expect(await setFlowStepsCore(actor, { flowId: flow.id, steps: [edit, bad] }), error).toEqual({ success: false, error });
      }

      const steps = await prisma.flowStep.findMany({ where: { flowId: flow.id }, include: { actors: true } });
      expect(steps.map((s) => [s.id, s.note, s.actors.map((a) => a.actorId)])).toEqual([[kept.id, loc('kept'), [own.id]]]);
      expect(await prisma.flowStep.findUnique({ where: { id: stepOfOtherFlow.id } })).not.toBeNull();
    });
  });
});
