import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import {
  createTestActor,
  createTestNode,
  createTestOverview,
  createTestProject,
  createTestScreen,
  loc,
} from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

async function expectUnique(p: Promise<unknown>) {
  await expect(p).rejects.toMatchObject({ code: 'P2002' });
}

const ac = (screenId: string, number: number, externalKey: string | null) =>
  prisma.acceptanceCriterion.create({ data: { screenId, number, order: number, given: 'g', when: 'w', then: 't', externalKey } });
const design = (screenId: string, externalKey: string | null) =>
  prisma.design.create({ data: { screenId, label: 'D', order: 0, backgroundImage: '/x', width: 1, height: 1, externalKey } });
const question = (projectId: string, number: number, externalKey: string | null) =>
  prisma.question.create({ data: { projectId, number, body: loc('q') as unknown as object, externalKey } });
const shared = (projectId: string, code: string, externalKey: string | null) =>
  prisma.sharedSpec.create({ data: { projectId, code, name: code, logic: loc('l') as unknown as object, externalKey } });

describe('spec import external keys', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('Node: unique per screen, null repeats, same key on another screen', async () => {
    const project = await createTestProject();
    const s1 = await createTestScreen(project.id, { screenId: 'S1' });
    const s2 = await createTestScreen(project.id, { screenId: 'S2' });
    await prisma.node.create({ data: { ...(await nodeData(s1.id)), externalKey: 'B6' } });
    await expectUnique(prisma.node.create({ data: { ...(await nodeData(s1.id)), externalKey: 'B6' } }));
    await createTestNode(s1.id);
    await createTestNode(s1.id);
    await prisma.node.create({ data: { ...(await nodeData(s2.id)), externalKey: 'B6' } });
  });

  it('AcceptanceCriterion and Design: unique per screen', async () => {
    const project = await createTestProject();
    const s1 = await createTestScreen(project.id, { screenId: 'S1' });
    const s2 = await createTestScreen(project.id, { screenId: 'S2' });
    await ac(s1.id, 1, 'AC-1');
    await expectUnique(ac(s1.id, 2, 'AC-1'));
    await ac(s1.id, 3, null);
    await ac(s1.id, 4, null);
    await ac(s2.id, 1, 'AC-1');
    await design(s1.id, 'boxes');
    await expectUnique(design(s1.id, 'boxes'));
    await design(s1.id, null);
    await design(s1.id, null);
    await design(s2.id, 'boxes');
  });

  it('Question and SharedSpec: unique per project', async () => {
    const p1 = await createTestProject({ name: 'P1' });
    const p2 = await createTestProject({ name: 'P2' });
    await question(p1.id, 1, 'S1/Q1');
    await expectUnique(question(p1.id, 2, 'S1/Q1'));
    await question(p1.id, 3, null);
    await question(p1.id, 4, null);
    await question(p2.id, 1, 'S1/Q1');
    await shared(p1.id, 'CS-01', '_common/x');
    await expectUnique(shared(p1.id, 'CS-02', '_common/x'));
    await shared(p1.id, 'CS-03', null);
    await shared(p1.id, 'CS-04', null);
    await shared(p2.id, 'CS-01', '_common/x');
  });

  it('Actor: unique per overview', async () => {
    const p1 = await createTestProject({ name: 'P1' });
    const p2 = await createTestProject({ name: 'P2' });
    const o1 = await createTestOverview(p1.id);
    const o2 = await createTestOverview(p2.id);
    const actor = (overviewId: string, externalKey: string | null) =>
      prisma.actor.create({ data: { overviewId, name: loc('A') as unknown as object, order: 0, externalKey } });
    await actor(o1.id, 'Customer');
    await expectUnique(actor(o1.id, 'Customer'));
    await actor(o1.id, null);
    await actor(o1.id, null);
    await actor(o2.id, 'Customer');
    await createTestActor(o1.id);
  });

  it('import hashes are stored and optional', async () => {
    const project = await createTestProject();
    const o = await prisma.projectOverview.create({ data: { projectId: project.id, importHash: 'abc' } });
    expect(o.importHash).toBe('abc');
    const s = await createTestScreen(project.id);
    const n = await prisma.node.create({ data: { ...(await nodeData(s.id)), importHash: 'h' } });
    expect(n.importHash).toBe('h');
    expect((await createTestNode(s.id)).importHash).toBeNull();
  });
});

async function nodeData(screenId: string) {
  const count = await prisma.node.count({ where: { screenId } });
  return { screenId, itemName: loc('I') as unknown as object, itemType: 'Text', badgeNumber: count + 1, zOrder: count + 1 };
}
