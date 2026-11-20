import { beforeEach, describe, expect, it, vi } from 'vitest';

const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = { current: null };
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));
vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('test session not set');
    return sessionRef.current;
  },
  getOptionalSession: async () => sessionRef.current,
}));

const { NOT_FOUND_ERROR } = await import('@/lib/spec-write/errors');
const comments = await import('@/lib/actions/comments');
const review = await import('@/lib/actions/review');
const f = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');
const { prisma } = await import('@/lib/prisma');

async function world(status = 'draft') {
  const project = await f.createTestProject({ grantExisting: false });
  const screen = await f.createTestScreen(project.id, { status });
  const node = await f.createTestNode(screen.id);
  const author = await f.createTestUser({ grantExisting: false });
  await f.grantProject(author.id, project.id, ['editor']);
  const comment = await prisma.nodeComment.create({ data: { nodeId: node.id, authorId: author.id, body: 'please fix' } });
  return { project, screen, node, comment };
}
async function userWith(projectId: string, roles: string[] | null, globalRole = 'editor') {
  const user = await f.createTestUser({ role: globalRole, grantExisting: false });
  if (roles) await f.grantProject(user.id, projectId, roles);
  sessionRef.current = f.actorFor(user);
  return user;
}

describe('comments under project access', () => {
  beforeEach(resetUnitTestDb);

  it('an outsider can neither comment nor resolve, and sees not-found', async () => {
    const w = await world();
    await userWith(w.project.id, null);
    expect(await comments.createComment(w.node.id, 'hi')).toEqual({ success: false, error: NOT_FOUND_ERROR });
    expect(await comments.resolveComment(w.comment.id, true)).toEqual({ success: false, error: NOT_FOUND_ERROR });
  });

  it('a viewer comments but cannot resolve another\'s comment', async () => {
    const w = await world();
    await userWith(w.project.id, []);
    const created = await comments.createComment(w.node.id, 'question');
    expect(created.success).toBe(true);
    const refused = await comments.resolveComment(w.comment.id, true);
    expect(refused).toEqual({ success: false, error: 'Only the author, a reviewer, or an admin can resolve this comment.' });
    // …but may resolve their own.
    if (created.success) expect((await comments.resolveComment(created.data.id, true)).success).toBe(true);
  });

  it('a project reviewer resolves anyone\'s comment, even as a global editor', async () => {
    const w = await world();
    await userWith(w.project.id, ['reviewer'], 'editor');
    expect((await comments.resolveComment(w.comment.id, true)).success).toBe(true);
  });

  it('a GLOBAL reviewer with only viewer on this project cannot resolve others\' comments', async () => {
    const w = await world();
    await userWith(w.project.id, [], 'reviewer');
    expect((await comments.resolveComment(w.comment.id, true)).success).toBe(false);
  });
});

describe('review gate under project access', () => {
  beforeEach(resetUnitTestDb);

  it('an outsider gets not-found, not the role error', async () => {
    const w = await world('review');
    await userWith(w.project.id, null);
    expect(await review.transitionScreenStatus(w.screen.id, 'approve')).toEqual({ success: false, error: NOT_FOUND_ERROR });
  });

  it('a global editor holding only reviewer on this project may approve but not submit', async () => {
    const w = await world('review');
    await userWith(w.project.id, ['reviewer'], 'editor');
    expect((await review.transitionScreenStatus(w.screen.id, 'approve')).success).toBe(true);
    const other = await world('draft');
    await f.grantProject(sessionRef.current!.id, other.project.id, ['reviewer']);
    expect(await review.transitionScreenStatus(other.screen.id, 'submit')).toEqual({ success: false, error: 'Your role does not allow this transition.' });
  });

  it('a maintainer may reopen an approved screen; an editor may not', async () => {
    const w = await world('approved');
    await userWith(w.project.id, ['editor']);
    expect(await review.transitionScreenStatus(w.screen.id, 'reopen', 'Pricing changed')).toEqual({ success: false, error: 'Your role does not allow this transition.' });
    await userWith(w.project.id, ['maintainer']);
    expect((await review.transitionScreenStatus(w.screen.id, 'reopen', 'Pricing changed')).success).toBe(true);
  });
});
