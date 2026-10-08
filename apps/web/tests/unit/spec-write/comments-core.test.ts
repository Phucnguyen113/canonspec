// Source-derived contract tests for comments-core.ts (2026-08-27-mcp-write-tools, phase 2),
// written against lib/actions/comments.ts's pre-extraction behavior. Proves no screen lock is
// taken (comments work on an approved screen) and the resolve domain check (author or
// reviewer/admin) lives in the core.
import { beforeEach, describe, expect, it } from 'vitest';
import { createCommentCore, resolveCommentCore } from '@/lib/spec-write/comments-core';
import { actorFor, createTestNode, createTestProject, createTestScreen, createTestUser } from '../support/fixtures';
import { resetUnitTestDb } from '../support/reset-db';

describe('createCommentCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('creates a comment attributed to the actor', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id);

    const result = await createCommentCore(actorFor(user), node.id, '  needs review  ');
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.body).toBe('needs review');
  });

  it('rejects an empty (whitespace-only) comment body', async () => {
    const user = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id);

    const result = await createCommentCore(actorFor(user), node.id, '   ');
    expect(result).toEqual({ success: false, error: 'Comment cannot be empty.' });
  });

  it('any valid role -- including reviewer -- can comment, even on an approved screen', async () => {
    const reviewer = await createTestUser({ role: 'reviewer' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id, { status: 'approved' });
    const node = await createTestNode(screen.id);

    const result = await createCommentCore(actorFor(reviewer), node.id, 'looks fine');
    expect(result.success).toBe(true);
  });
});

describe('resolveCommentCore', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('the comment author can resolve their own comment', async () => {
    const author = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id);
    const created = await createCommentCore(actorFor(author), node.id, 'x');
    if (!created.success) throw new Error('setup failed');

    const result = await resolveCommentCore(actorFor(author), created.data.id, true);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.resolvedAt).not.toBeNull();
  });

  it('a reviewer can resolve a comment they did not author; another editor cannot', async () => {
    const author = await createTestUser({ role: 'editor' });
    const reviewer = await createTestUser({ role: 'reviewer' });
    const otherEditor = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id);
    const created = await createCommentCore(actorFor(author), node.id, 'x');
    if (!created.success) throw new Error('setup failed');

    const byReviewer = await resolveCommentCore(actorFor(reviewer), created.data.id, true);
    expect(byReviewer.success).toBe(true);

    const byOtherEditor = await resolveCommentCore(actorFor(otherEditor), created.data.id, true);
    expect(byOtherEditor).toEqual({ success: false, error: 'Only the author, a reviewer, or an admin can resolve this comment.' });
  });

  it('resolved:false clears resolvedAt (reopening a resolved comment)', async () => {
    const author = await createTestUser({ role: 'editor' });
    const project = await createTestProject();
    const screen = await createTestScreen(project.id);
    const node = await createTestNode(screen.id);
    const created = await createCommentCore(actorFor(author), node.id, 'x');
    if (!created.success) throw new Error('setup failed');
    await resolveCommentCore(actorFor(author), created.data.id, true);

    const reopened = await resolveCommentCore(actorFor(author), created.data.id, false);
    expect(reopened.success).toBe(true);
    if (reopened.success) expect(reopened.data.resolvedAt).toBeNull();
  });
});
