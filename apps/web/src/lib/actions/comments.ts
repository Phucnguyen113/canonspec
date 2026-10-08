'use server';

// Per-node review comments (Phase 5, 2026-08-13-audit-collaboration). Any signed-in role can
// comment (including a reviewer, whose only other affordance on spec content is read + gate
// transitions) -- resolve is narrower: the comment's own author, or a reviewer on the comment's project. No delete
// v1 (no requirement needs it; resolve already hides noise from the count). Delegates to
// spec-write/comments-core.ts (2026-08-27-mcp-write-tools, phase 2).
import { revalidatePath } from 'next/cache';
import { tryAuthorize } from '@/lib/project-access';
import { createCommentCore, resolveCommentCore } from '@/lib/spec-write/comments-core';
import type { NodeCommentDTO } from '@/lib/review-dto';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export const createComment = withUsage('createComment', async (nodeId: string, body: string): Promise<ActionResult<NodeCommentDTO>> => {
  const auth = await tryAuthorize({ nodeId });
  if (!auth.ok) return { success: false, error: auth.error };
  const result = await createCommentCore(auth.user, nodeId, body);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return result;
});

export const resolveComment = withUsage('resolveComment', async (commentId: string, resolved: boolean): Promise<ActionResult<NodeCommentDTO>> => {
  const auth = await tryAuthorize({ commentId });
  if (!auth.ok) return { success: false, error: auth.error };
  const result = await resolveCommentCore(auth.user, commentId, resolved);
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return result;
});
