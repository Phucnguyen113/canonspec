// Data migration: subjects reopened before change requests existed get a one-member 'reopen' CR.
// Reads the SQL from the shipped migration file and runs it against seeded rows, so the test
// cannot drift from what actually runs on rollout day.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import { actorFor, createTestFlow, createTestOverview, createTestProject, createTestScreen, createTestUser, loc, screenWith } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

const MIGRATIONS = path.resolve(__dirname, '../../../prisma/migrations');

function backfillSql(): string {
  const dir = readdirSync(MIGRATIONS).find((name) => name.endsWith('_change_request_backfill'));
  if (!dir) throw new Error('change_request_backfill migration not found');
  return readFileSync(path.join(MIGRATIONS, dir, 'migration.sql'), 'utf8');
}
const runBackfill = () => prisma.$executeRawUnsafe(backfillSql());

let t0 = Date.now();
const at = () => new Date((t0 += 1000));
async function screenEvent(screenId: string, actorId: string, action: string) {
  await prisma.reviewEvent.create({ data: { screenId, actorId, action, createdAt: at() } });
}

beforeEach(resetUnitTestDb);

async function seed() {
  const user = await createTestUser({ role: 'admin' });
  const other = await createTestUser({ role: 'editor' });
  const project = await createTestProject();
  const a = await createTestScreen(project.id, { screenId: 'S_A', name: 'Screen A', status: 'draft' });
  await screenEvent(a.id, user.id, 'approve');
  await screenEvent(a.id, other.id, 'reopen');
  const b = await createTestScreen(project.id, { screenId: 'S_B', name: 'Screen B', status: 'review' });
  await screenEvent(b.id, user.id, 'approve');
  await screenEvent(b.id, user.id, 'reopen');
  await screenEvent(b.id, other.id, 'submit');
  const c = await createTestScreen(project.id, { screenId: 'S_C', name: 'Screen C', status: 'draft' });
  await screenEvent(c.id, user.id, 'submit');
  // Primary language 'vi' has no text: the name falls back to any language that does.
  const flow = await createTestFlow(project.id, { code: 'FL-01', name: { en: 'Checkout', vi: '' }, status: 'draft' });
  await prisma.project.update({ where: { id: project.id }, data: { primaryLanguage: 'vi' } });
  await prisma.narrativeReviewEvent.createMany({
    data: [
      { flowId: flow.id, actorId: user.id, action: 'approve', createdAt: at() },
      { flowId: flow.id, actorId: user.id, action: 'reopen', createdAt: at() },
    ],
  });
  return { user, other, project, a, b, c, flow };
}

describe('change request backfill', () => {
  it('wraps reopened screens and flows in CR-1..3, skips never-approved ones, and is idempotent', async () => {
    const { user, other, project, a, b, c, flow } = await seed();
    await runBackfill();

    const crs = await prisma.changeRequest.findMany({ where: { projectId: project.id }, orderBy: { number: 'asc' }, include: { members: true, events: true } });
    expect(crs.map((x) => x.number)).toEqual([1, 2, 3]);
    expect(crs.every((x) => x.kind === 'reopen' && x.reason === '' && x.createdVia === 'ui')).toBe(true);
    const byTarget = new Map(crs.map((x) => [x.members[0].targetId, x]));
    expect(byTarget.get(a.id)).toMatchObject({ status: 'open', title: 'Screen A', createdById: other.id });
    expect(byTarget.get(b.id)).toMatchObject({ status: 'in_review', title: 'Screen B', createdById: user.id });
    expect(byTarget.get(flow.id)).toMatchObject({ status: 'open', title: 'Checkout', createdById: user.id });
    expect(byTarget.has(c.id)).toBe(false);
    for (const cr of crs) {
      expect(cr.members).toHaveLength(1);
      expect(cr.members[0]).toMatchObject({ baseline: null, pending: false, isNew: false, addedById: cr.createdById });
      expect(cr.members[0].openLockKey).toBe(`${cr.members[0].kind}:${cr.members[0].targetId}`);
      expect(cr.events.map((e) => [e.action, e.data, e.actorId])).toEqual([['created', { backfill: true }, cr.createdById]]);
    }
    expect(byTarget.get(a.id)!.members[0]).toMatchObject({ kind: 'screen', targetCode: 'S_A', targetName: 'Screen A' });
    expect(byTarget.get(flow.id)!.members[0]).toMatchObject({ kind: 'flow', targetCode: 'FL-01', targetName: 'Checkout' });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).nextChangeRequestNumber).toBe(4);

    await runBackfill();
    expect(await prisma.changeRequest.count()).toBe(3);
    expect(await prisma.changeRequestMember.count()).toBe(3);
    expect(await prisma.changeRequestEvent.count()).toBe(3);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).nextChangeRequestNumber).toBe(4);
  });

  it('wraps a reopened overview using the project name, falling back to the approve actor', async () => {
    const user = await createTestUser({ role: 'admin' });
    const project = await createTestProject({ name: 'Acme' });
    const overview = await createTestOverview(project.id, { body: loc('x'), status: 'review' });
    await prisma.narrativeReviewEvent.create({ data: { overviewId: overview.id, actorId: user.id, action: 'approve', createdAt: at() } });
    await runBackfill();
    const cr = await prisma.changeRequest.findFirstOrThrow({ where: { projectId: project.id }, include: { members: true } });
    expect(cr).toMatchObject({ number: 1, status: 'in_review', title: 'Acme', createdById: user.id });
    expect(cr.members[0]).toMatchObject({ kind: 'overview', targetId: overview.id, targetCode: 'OVERVIEW', targetName: 'Acme' });
  });

  it('numbers after the project counter', async () => {
    const { project } = await seed();
    await prisma.project.update({ where: { id: project.id }, data: { nextChangeRequestNumber: 5 } });
    await runBackfill();
    const numbers = (await prisma.changeRequest.findMany({ where: { projectId: project.id }, select: { number: true } })).map((x) => x.number).sort();
    expect(numbers).toEqual([5, 6, 7]);
  });

  it('a flow whose name is not a JSON object does not abort the migration', async () => {
    const user = await createTestUser({ role: 'admin' });
    const project = await createTestProject();
    const bare = await createTestFlow(project.id, { code: 'FL-STR', status: 'draft' });
    await prisma.flow.update({ where: { id: bare.id }, data: { name: 'Bare string name' } });
    const empty = await createTestFlow(project.id, { code: 'FL-NUM', status: 'draft' });
    await prisma.flow.update({ where: { id: empty.id }, data: { name: 42 } });
    for (const f of [bare, empty]) {
      await prisma.narrativeReviewEvent.create({ data: { flowId: f.id, actorId: user.id, action: 'approve', createdAt: at() } });
    }
    await runBackfill();
    const names = new Map(
      (await prisma.changeRequestMember.findMany({ where: { kind: 'flow' } })).map((m) => [m.targetId, m.targetName]),
    );
    expect(names.get(bare.id)).toBe('Bare string name');
    expect(names.get(empty.id)).toBe('FL-NUM');
  });

  it('falls back to the first language by key when the primary language has no text', async () => {
    const user = await createTestUser({ role: 'admin' });
    const project = await createTestProject();
    await prisma.project.update({ where: { id: project.id }, data: { primaryLanguage: 'vi' } });
    // jsonb stores shorter keys first, so without an ORDER BY 'zh' would win over 'abc'.
    const flow = await createTestFlow(project.id, { code: 'FL-01', name: { vi: '', zh: 'Zed', abc: 'Alpha' } as never, status: 'draft' });
    await prisma.narrativeReviewEvent.create({ data: { flowId: flow.id, actorId: user.id, action: 'approve', createdAt: at() } });
    await runBackfill();
    expect((await prisma.changeRequestMember.findFirstOrThrow({ where: { targetId: flow.id } })).targetName).toBe('Alpha');
  });

  it("takes createdVia / addedVia / the event's via from the latest screen reopen", async () => {
    const user = await createTestUser({ role: 'admin' });
    const project = await createTestProject();
    const s = await createTestScreen(project.id, { status: 'draft' });
    await screenEvent(s.id, user.id, 'approve');
    await prisma.reviewEvent.create({ data: { screenId: s.id, actorId: user.id, action: 'reopen', via: 'agent', createdAt: at() } });
    await runBackfill();
    const cr = await prisma.changeRequest.findFirstOrThrow({ where: { projectId: project.id }, include: { members: true, events: true } });
    expect(cr.createdVia).toBe('agent');
    expect(cr.members[0].addedVia).toBe('agent');
    expect(cr.events[0].via).toBe('agent');
  });

  it('a target already in an explicit CR is not wrapped again', async () => {
    const { user, project, a, b, flow } = await seed();
    const explicit = await prisma.changeRequest.create({
      data: { projectId: project.id, number: 1, title: 'Explicit', status: 'open', kind: 'explicit', createdById: user.id },
    });
    await prisma.changeRequestMember.create({
      data: { changeRequestId: explicit.id, kind: 'screen', targetId: a.id, targetCode: 'S_A', targetName: 'Screen A', openLockKey: `screen:${a.id}`, addedById: user.id },
    });
    await prisma.project.update({ where: { id: project.id }, data: { nextChangeRequestNumber: 2 } });
    await runBackfill();
    const memberships = await prisma.changeRequestMember.findMany({ where: { targetId: a.id } });
    expect(memberships.map((m) => m.changeRequestId)).toEqual([explicit.id]);
    const wrapped = await prisma.changeRequestMember.findMany({ where: { changeRequest: { kind: 'reopen' } } });
    expect(wrapped.map((m) => m.targetId).sort()).toEqual([b.id, flow.id].sort());
    expect((await prisma.changeRequest.findMany({ where: { projectId: project.id }, select: { number: true } })).map((x) => x.number).sort()).toEqual([1, 2, 3]);
  });

  it('lets a backfilled screen be submitted, mirroring its change request', async () => {
    const actor = actorFor(await createTestUser({ role: 'admin' }));
    const a = await screenWith([{ written: true, confirmed: true }]);
    await screenEvent(a.id, actor.id, 'approve');
    await screenEvent(a.id, actor.id, 'reopen');
    await runBackfill();
    const res = await transitionScreenStatusCore(actor, a.id, 'submit', undefined);
    expect(res, JSON.stringify(res)).toMatchObject({ success: true, data: { status: 'review' } });
    const member = await prisma.changeRequestMember.findFirstOrThrow({ where: { targetId: a.id }, include: { changeRequest: true } });
    expect(member.changeRequest.status).toBe('in_review');
    const actions = (await prisma.changeRequestEvent.findMany({ where: { changeRequestId: member.changeRequestId } })).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['created', 'submitted']));
  });
});
