import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('test session not set');
    return sessionRef.current;
  },
}));

const { ForbiddenError } = await import('@/lib/auth-guard');
const { NOT_FOUND_ERROR } = await import('@/lib/spec-write/errors');
const access = await import('@/lib/project-access');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { prisma } = await import('@/lib/prisma');

async function world() {
  const project = await f.createTestProject({ grantExisting: false });
  const screen = await f.createTestScreen(project.id);
  const section = await f.createTestSection(screen.id);
  const design = await f.createTestDesign(screen.id);
  const node = await f.createTestNode(screen.id, { sectionId: section.id });
  const sharedSpec = await prisma.sharedSpec.create({ data: { projectId: project.id, code: 'CS-01', name: 'Rule', logic: f.loc('x') as unknown as object } });
  const author = await f.createTestUser({ grantExisting: false });
  const comment = await prisma.nodeComment.create({ data: { nodeId: node.id, authorId: author.id, body: 'hi' } });
  const ac = await prisma.acceptanceCriterion.create({ data: { screenId: screen.id, number: 1, given: 'g', when: 'w', then: 't', order: 1 } });
  return { project, screen, section, design, node, sharedSpec, comment, ac };
}

describe('projectIdOf', () => {
  beforeEach(resetUnitTestDb);

  it('maps every kind of id to its project', async () => {
    const w = await world();
    for (const target of [
      { projectId: w.project.id },
      { screenId: w.screen.id },
      { designId: w.design.id },
      { nodeId: w.node.id },
      { sectionId: w.section.id },
      { sharedSpecId: w.sharedSpec.id },
      { commentId: w.comment.id },
      { acId: w.ac.id },
    ]) {
      expect(await access.projectIdOf(target)).toBe(w.project.id);
    }
  });

  it('returns null for an id that does not exist', async () => {
    expect(await access.projectIdOf({ nodeId: 'nope' })).toBeNull();
    expect(await access.projectIdOf({ projectId: 'nope' })).toBeNull();
    expect(await access.projectIdOf({ acId: 'nope' })).toBeNull();
  });
});

describe('authorizeFor', () => {
  beforeEach(async () => {
    sessionRef.current = null;
    await resetUnitTestDb();
  });

  it('refuses a target carrying two ids instead of authorizing against the first', async () => {
    const a = await world();
    const b = await world();
    const user = await f.createTestUser({ grantExisting: false });
    await f.grantProject(user.id, a.project.id, ['editor']);
    await expect(
      access.authorizeFor(f.actorFor(user), { projectId: a.project.id, nodeId: b.node.id } as never, ['editor']),
    ).rejects.toBeInstanceOf(access.ProjectNotFoundError);
  });

  it('a user with no grant gets the same error as for an unknown id', async () => {
    const w = await world();
    const outsider = f.actorFor(await f.createTestUser({ grantExisting: false }));
    await expect(access.authorizeFor(outsider, { nodeId: w.node.id })).rejects.toBeInstanceOf(access.ProjectNotFoundError);
    await expect(access.authorizeFor(outsider, { nodeId: 'nope' })).rejects.toBeInstanceOf(access.ProjectNotFoundError);
  });

  it('a viewer passes an any-access check but is forbidden a write role', async () => {
    const w = await world();
    const user = await f.createTestUser({ grantExisting: false });
    await f.grantProject(user.id, w.project.id, []);
    const viewer = f.actorFor(user);
    const result = await access.authorizeFor(viewer, { screenId: w.screen.id });
    expect([...result.roles]).toEqual(['viewer']);
    await expect(access.authorizeFor(viewer, { screenId: w.screen.id }, ['editor'])).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('the global role grants nothing on a project: a global editor with a reviewer grant cannot edit', async () => {
    const w = await world();
    const user = await f.createTestUser({ role: 'editor', grantExisting: false });
    await f.grantProject(user.id, w.project.id, ['reviewer']);
    await expect(access.authorizeFor(f.actorFor(user), { nodeId: w.node.id }, ['editor'])).rejects.toBeInstanceOf(ForbiddenError);
    expect((await access.authorizeFor(f.actorFor(user), { nodeId: w.node.id }, ['reviewer'])).projectId).toBe(w.project.id);
  });

  it('admin passes everything without a grant, but still gets not-found for an unknown id', async () => {
    const w = await world();
    const admin = f.actorFor(await f.createTestUser({ role: 'admin' }));
    expect((await access.authorizeFor(admin, { designId: w.design.id }, ['maintainer'])).projectId).toBe(w.project.id);
    await expect(access.authorizeFor(admin, { designId: 'nope' })).rejects.toBeInstanceOf(access.ProjectNotFoundError);
  });
});

describe('tryAuthorize', () => {
  beforeEach(resetUnitTestDb);

  it('turns not-found and forbidden into ActionResult-shaped errors', async () => {
    const w = await world();
    const user = await f.createTestUser({ grantExisting: false });
    sessionRef.current = f.actorFor(user);
    expect(await access.tryAuthorize({ nodeId: w.node.id })).toEqual({ ok: false, error: NOT_FOUND_ERROR });
    await f.grantProject(user.id, w.project.id, []);
    const forbidden = await access.tryAuthorize({ nodeId: w.node.id }, ['editor']);
    expect(forbidden.ok).toBe(false);
    expect(!forbidden.ok && forbidden.error).toBe(new ForbiddenError().message);
    const ok = await access.tryAuthorize({ nodeId: w.node.id });
    expect(ok.ok && ok.user.id).toBe(user.id);
  });
});

describe('classifySpecWriteError', () => {
  it('passes both refusals through instead of hiding them as unexpected', async () => {
    const { classifySpecWriteError } = await import('@/lib/spec-write/errors');
    expect(classifySpecWriteError(new access.ProjectNotFoundError(), 'test')).toBe(NOT_FOUND_ERROR);
    expect(classifySpecWriteError(new ForbiddenError(), 'test')).toBe(new ForbiddenError().message);
  });
});

describe('accessibleProjectIds', () => {
  beforeEach(resetUnitTestDb);

  it('lists granted projects, filtered by role when asked; admin gets all', async () => {
    const a = await f.createTestProject({ grantExisting: false });
    const b = await f.createTestProject({ grantExisting: false });
    await f.createTestProject({ grantExisting: false });
    const user = await f.createTestUser({ grantExisting: false });
    await f.grantProject(user.id, a.id, ['editor']);
    await f.grantProject(user.id, b.id, []);
    expect((await access.accessibleProjectIds(f.actorFor(user))) as string[]).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(((await access.accessibleProjectIds(f.actorFor(user))) as string[]).length).toBe(2);
    expect(await access.accessibleProjectIds(f.actorFor(user), ['editor'])).toEqual([a.id]);
    expect(await access.accessibleProjectIds(f.actorFor(await f.createTestUser({ role: 'admin' })))).toBe('all');
    expect(access.projectWhere('all')).toEqual({});
    expect(access.projectWhere([a.id])).toEqual({ id: { in: [a.id] } });
  });
});

describe('acId target', () => {
  beforeEach(async () => {
    sessionRef.current = null;
    await resetUnitTestDb();
  });

  it('tryAuthorize: editor ok, reviewer forbidden, unknown id not found', async () => {
    const w = await world();
    const editor = await f.createTestUser({ grantExisting: false });
    await f.grantProject(editor.id, w.project.id, ['editor']);
    const reviewer = await f.createTestUser({ grantExisting: false });
    await f.grantProject(reviewer.id, w.project.id, ['reviewer']);

    sessionRef.current = { id: editor.id, role: editor.role, githubLogin: null };
    expect((await access.tryAuthorize({ acId: w.ac.id }, ['editor'])).ok).toBe(true);
    const missing = await access.tryAuthorize({ acId: 'nope' }, ['editor']);
    expect(missing).toEqual({ ok: false, error: NOT_FOUND_ERROR });

    sessionRef.current = { id: reviewer.id, role: reviewer.role, githubLogin: null };
    expect((await access.tryAuthorize({ acId: w.ac.id }, ['editor'])).ok).toBe(false);
    expect((await access.tryAuthorize({ acId: w.ac.id })).ok).toBe(true);
  });

  it('mcpAuthorize resolves acId', async () => {
    const w = await world();
    const editor = await f.createTestUser({ grantExisting: false });
    await f.grantProject(editor.id, w.project.id, ['editor']);
    const { mcpAuthorize } = await import('@/lib/mcp/authorize');
    expect((await mcpAuthorize(f.actorFor(editor), { acId: w.ac.id }, ['editor'])).ok).toBe(true);
    expect((await mcpAuthorize(f.actorFor(editor), { acId: 'nope' }, ['editor'])).ok).toBe(false);
  });
});
