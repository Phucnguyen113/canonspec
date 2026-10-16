import { beforeEach, describe, expect, it, vi } from 'vitest';

const actorRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };

vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => {
    if (!actorRef.current) throw new Error('test actor not set');
    return actorRef.current;
  },
}));

const { prisma } = await import('@/lib/prisma');
const A = await import('@/lib/actions/acceptance-criteria');
const { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser, grantProject } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

const input = (extra: Record<string, unknown> = {}) => ({ given: 'g', when: 'w', then: 't', verify: 'manual', sectionId: null, targetIds: [] as string[], ...extra });

async function setup(roles: string[], status = 'draft') {
  const project = await createTestProject();
  const user = await createTestUser({ role: 'editor' });
  await grantProject(user.id, project.id, roles);
  actorRef.current = actorFor(user);
  const screen = await createTestScreen(project.id, { status });
  return { project, user, screen };
}

describe('acceptance criteria actions', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('reviewer cannot write anything', async () => {
    const { screen } = await setup(['reviewer']);
    const ac = await prisma.acceptanceCriterion.create({ data: { screenId: screen.id, number: 1, given: 'g', when: 'w', then: 't', order: 0 } });
    const stamp = ac.updatedAt.toISOString();
    const results = [
      await A.createAcceptanceCriterion(screen.id, input() as never),
      await A.updateAcceptanceCriterion(ac.id, { given: 'x' }, stamp),
      await A.confirmAcceptanceCriteria(screen.id, [{ id: ac.id, expectedUpdatedAt: stamp }]),
      await A.deleteAcceptanceCriterion(ac.id),
      await A.moveAcceptanceCriterion(ac.id, { direction: 'down' }, stamp),
      await A.saveScreenFixture(screen.id, 'fx'),
    ];
    for (const r of results) expect(r.success).toBe(false);
    expect(await prisma.acceptanceCriterion.count()).toBe(1);
    expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: ac.id } })).given).toBe('g');
  });

  it('viewer can list', async () => {
    const { screen } = await setup([]);
    const r = await A.listAcceptanceCriteria(screen.id);
    expect(r.success).toBe(true);
  });

  it('non-member cannot list', async () => {
    const { screen } = await setup([]);
    const other = await createTestUser({ role: 'editor', grantExisting: false });
    actorRef.current = actorFor(other);
    expect((await A.listAcceptanceCriteria(screen.id)).success).toBe(false);
  });

  it('editor creates a confirmed AC on an approved screen', async () => {
    const { screen } = await setup(['editor'], 'approved');
    const r = await A.createAcceptanceCriterion(screen.id, input() as never);
    expect(r.success).toBe(true);
    const row = await prisma.acceptanceCriterion.findFirstOrThrow({ where: { screenId: screen.id } });
    expect(row.status).toBe('confirmed');
  });

  it('editor updates, moves, fixture and deletes', async () => {
    const { screen } = await setup(['editor'], 'approved');
    await A.createAcceptanceCriterion(screen.id, input() as never);
    const ac = await prisma.acceptanceCriterion.findFirstOrThrow({ where: { screenId: screen.id } });
    const u = await A.updateAcceptanceCriterion(ac.id, { given: 'new' }, ac.updatedAt.toISOString());
    expect(u.success).toBe(true);
    expect((await A.saveScreenFixture(screen.id, 'fx')).success).toBe(true);
    const fresh = await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: ac.id } });
    expect((await A.moveAcceptanceCriterion(ac.id, { direction: 'down' }, fresh.updatedAt.toISOString())).success).toBe(true);
    expect((await A.deleteAcceptanceCriterion(ac.id)).success).toBe(true);
    expect(await prisma.acceptanceCriterion.count()).toBe(0);
  });

  it('editor can confirm own-screen suggested ACs', async () => {
    const { screen } = await setup(['editor']);
    const ac = await prisma.acceptanceCriterion.create({ data: { screenId: screen.id, number: 1, given: 'g', when: 'w', then: 't', order: 0, status: 'suggested' } });
    const r = await A.confirmAcceptanceCriteria(screen.id, [{ id: ac.id, expectedUpdatedAt: ac.updatedAt.toISOString() }]);
    expect(r.success).toBe(true);
    expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: ac.id } })).status).toBe('confirmed');
  });

  it('editor of A cannot confirm an AC of project B via A screenId', async () => {
    const { screen: screenA } = await setup(['editor']);
    const projectB = await createTestProject();
    const screenB = await createTestScreen(projectB.id);
    const foreign = await prisma.acceptanceCriterion.create({ data: { screenId: screenB.id, number: 1, given: 'g', when: 'w', then: 't', order: 0, status: 'suggested' } });
    const own = await prisma.acceptanceCriterion.create({ data: { screenId: screenA.id, number: 1, given: 'g', when: 'w', then: 't', order: 0, status: 'suggested' } });
    const r = await A.confirmAcceptanceCriteria(screenA.id, [
      { id: own.id, expectedUpdatedAt: own.updatedAt.toISOString() },
      { id: foreign.id, expectedUpdatedAt: foreign.updatedAt.toISOString() },
    ]);
    expect(r.success).toBe(false);
    expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: foreign.id } })).status).toBe('suggested');
    expect((await prisma.acceptanceCriterion.findUniqueOrThrow({ where: { id: own.id } })).status).toBe('suggested');
  });

  it('create rejects a target node from another screen', async () => {
    const { project, screen } = await setup(['editor']);
    const other = await createTestScreen(project.id);
    const node = await createTestNode(other.id);
    const r = await A.createAcceptanceCriterion(screen.id, input({ targetIds: [node.id] }) as never);
    expect(r.success).toBe(false);
    expect(await prisma.acceptanceCriterion.count()).toBe(0);
  });
});
