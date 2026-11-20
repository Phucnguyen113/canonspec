// Task 6 (2026-11-20-change-request-mcp): a screen, flow or shared spec created with a
// changeRequestId joins that CR as a new member in the same transaction.
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { createScreenCore } from '@/lib/spec-write/screens-core';
import { createFlowCore } from '@/lib/spec-write/flows-core';
import { createSharedSpecCore } from '@/lib/spec-write/shared-spec-core';
import { createChangeRequestCore } from '@/lib/change-request/core';
import { actorFor, createTestProject, createTestScreen, createTestUser, grantProject, loc } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const agent = { via: 'agent' as const };
type Actor = ReturnType<typeof actorFor>;
let admin: Actor;
beforeEach(async () => {
  await resetUnitTestDb();
  admin = actorFor(await createTestUser({ role: 'admin' }));
});

async function cr(projectId: string) {
  const seed = await createTestScreen(projectId, { screenId: 'SEED', name: 'Seed' });
  const res = await createChangeRequestCore(admin, { projectId, title: 'Add things', reason: 'new', members: [{ kind: 'screen', targetId: seed.id }] }, agent);
  if (!res.success) throw new Error(res.error);
  return res.data;
}

type Kind = 'screen' | 'flow' | 'shared_spec';
const create = (actor: Actor, kind: Kind, projectId: string, changeRequestId?: string) => {
  const options = { ...agent, changeRequestId };
  if (kind === 'screen') return createScreenCore(actor, { projectId, screenCode: 'NEW1', name: 'New' }, options);
  if (kind === 'flow') return createFlowCore(actor, { projectId, name: loc('New flow') }, options);
  return createSharedSpecCore(actor, { projectId, name: 'Rule', logic: loc('Do it') }, options);
};
const countOf = (kind: Kind, projectId: string) =>
  kind === 'screen'
    ? prisma.screen.count({ where: { projectId, screenId: 'NEW1' } })
    : kind === 'flow' ? prisma.flow.count({ where: { projectId } }) : prisma.sharedSpec.count({ where: { projectId } });

describe.each(['screen', 'flow', 'shared_spec'] as const)('create %s inside a CR', (kind) => {
  it('joins as a new, non-pending member and logs members_added', async () => {
    const project = await createTestProject();
    const c = await cr(project.id);
    const res = await create(admin, kind, project.id, c.id);
    expect(res.success).toBe(true);
    const member = await prisma.changeRequestMember.findFirstOrThrow({ where: { changeRequestId: c.id, kind, isNew: true } });
    expect(member).toMatchObject({ isNew: true, pending: false, addedVia: 'agent' });
    const events = await prisma.changeRequestEvent.findMany({ where: { changeRequestId: c.id, action: 'members_added' } });
    expect(events.some((e) => JSON.stringify(e.data).includes(member.targetId))).toBe(true);
  });

  it('refuses a CR of another project and creates nothing', async () => {
    const project = await createTestProject();
    const other = await createTestProject({ name: 'Other' });
    const foreign = await cr(other.id);
    const res = await create(admin, kind, project.id, foreign.id);
    expect(res).toMatchObject({ success: false, error: 'Change request not found.' });
    expect(await countOf(kind, project.id)).toBe(0);
  });

  it('refuses a CR in review and creates nothing', async () => {
    const project = await createTestProject();
    const c = await cr(project.id);
    await prisma.changeRequest.update({ where: { id: c.id }, data: { status: 'in_review' } });
    const res = await create(admin, kind, project.id, c.id);
    expect(res.success).toBe(false);
    expect(await countOf(kind, project.id)).toBe(0);
  });

  it('refuses a caller without the editor role and creates nothing', async () => {
    const project = await createTestProject();
    const c = await cr(project.id);
    const viewer = actorFor(await createTestUser({ role: 'viewer' }));
    await grantProject(viewer.id, project.id, []);
    const res = await create(viewer, kind, project.id, c.id);
    expect(res.success).toBe(false);
    expect(await countOf(kind, project.id)).toBe(0);
  });
});

it('without a changeRequestId nothing joins', async () => {
  const project = await createTestProject();
  const c = await cr(project.id);
  await create(admin, 'screen', project.id);
  expect(await prisma.changeRequestMember.count({ where: { changeRequestId: c.id } })).toBe(1);
});
