import { beforeEach, describe, expect, it } from 'vitest';
import { loadRepoSpecInput, projectFolderName } from '@/lib/spec-sync/load-repo-spec-input';
import { prisma } from '@/lib/prisma';
import {
  createTestActor,
  createTestFlow,
  createTestFlowStep,
  createTestNode,
  createTestOverview,
  createTestProject,
  createTestScreen,
  createTestSharedSpec,
  loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('projectFolderName', () => {
  it('slugs ASCII names and falls back to project when nothing ASCII is left', () => {
    expect(projectFolderName('Shop App')).toBe('Shop_App');
    expect(projectFolderName('ショップ')).toBe('project');
  });
});

describe('loadRepoSpecInput', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('returns null for an unknown project', async () => {
    expect(await loadRepoSpecInput('does-not-exist')).toBeNull();
  });

  it('loads the whole spec in a stable order', async () => {
    const project = await createTestProject({ name: 'Shop App' });
    const overview = await createTestOverview(project.id);
    const actor2 = await createTestActor(overview.id, { name: loc('Admin'), order: 1 });
    const actor1 = await createTestActor(overview.id, { name: loc('Customer'), order: 0 });
    const screenB = await createTestScreen(project.id, { screenId: 'B_01', name: 'Cart' });
    const screenA = await createTestScreen(project.id, { screenId: 'A_01', name: 'Home' });
    await createTestSharedSpec(project.id, { code: 'CS-01' });
    const flow = await createTestFlow(project.id, { code: 'FL-01' });
    await createTestFlowStep(flow.id, { order: 1, screenId: screenB.id, actorIds: [actor2.id, actor1.id] });
    await createTestFlowStep(flow.id, { order: 0, screenId: screenA.id });
    const nodeA = await createTestNode(screenA.id, { badgeNumber: 1 });
    const nodeB = await createTestNode(screenA.id, { badgeNumber: 2 });
    await prisma.acceptanceCriterion.create({
      data: {
        screenId: screenA.id,
        number: 1,
        given: 'g',
        when: 'w',
        then: 't',
        order: 0,
        targets: { create: [{ nodeId: nodeB.id }, { nodeId: nodeA.id }] },
      },
    });
    await prisma.screenFixture.create({ data: { screenId: screenA.id, body: 'fixture body' } });

    const loaded = (await loadRepoSpecInput(project.id))!;
    expect(loaded.folderName).toBe('Shop_App');
    const { input } = loaded;
    expect(input.project.name).toBe('Shop App');
    expect(input.overview!.actors.map((a) => a.id)).toEqual([actor1.id, actor2.id]);
    expect(input.sharedSpecs).toHaveLength(1);
    expect(input.flows).toHaveLength(1);
    expect(input.flows[0].steps.map((s) => s.screenId)).toEqual([screenA.id, screenB.id]);
    expect(input.flows[0].steps[1].actorIds).toEqual([actor1.id, actor2.id].sort());
    expect(input.screens.map((s) => s.spec.screen.screenCode)).toEqual(['A_01', 'B_01']);
    expect(input.screens[0].fixture).toBe('fixture body');
    expect(input.screens[1].fixture).toBeNull();
    expect(input.screens[0].acceptanceCriteria).toHaveLength(1);
    expect(input.screens[0].acceptanceCriteria[0].targetNodeIds).toEqual([nodeA.id, nodeB.id].sort());
  });

  it('gives overview null when the project has none', async () => {
    const project = await createTestProject();
    const loaded = (await loadRepoSpecInput(project.id))!;
    expect(loaded.input.overview).toBeNull();
    expect(loaded.input.screens).toEqual([]);
  });
});
