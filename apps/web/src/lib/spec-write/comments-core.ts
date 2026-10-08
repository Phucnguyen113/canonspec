// Extracted from lib/actions/comments.ts (2026-08-27-mcp-write-tools, phase 2).
// "Extraction-lite": deliberately NO transaction and NO screen lock -- comments must stay
// discussable on an approved (locked) screen, and comments are not part of contentFingerprint
// (see plan's per-core table), so there is no fingerprint gate here either. The resolve
// domain check (author, or a reviewer on the comment's project) stays IN the core, not the caller -- it's
// authorization-of-parameters inseparable from the action itself, same reasoning as
// review-core's role matrix.
import 'server-only';
import { getProjectAccess } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import { toNodeCommentDTO, type NodeCommentDTO } from '@/lib/review-dto';
import type { ActionResult } from './action-result';
import { classifySpecWriteError } from './errors';

export async function createCommentCore(actor: SessionUser, nodeId: string, body: string): Promise<ActionResult<NodeCommentDTO>> {
  try {
    const trimmed = body.trim();
    if (!trimmed) {
      return { success: false, error: 'Comment cannot be empty.' };
    }

    const comment = await prisma.nodeComment.create({
      data: { nodeId, authorId: actor.id, body: trimmed },
      include: { author: { select: { name: true, githubLogin: true } } },
    });

    return { success: true, data: toNodeCommentDTO(comment) };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'createCommentCore') };
  }
}

export async function resolveCommentCore(actor: SessionUser, commentId: string, resolved: boolean): Promise<ActionResult<NodeCommentDTO>> {
  try {
    const existing = await prisma.nodeComment.findUniqueOrThrow({
      where: { id: commentId },
      include: { node: { select: { screen: { select: { projectId: true } } } } },
    });
    const access = await getProjectAccess(actor, existing.node.screen.projectId);
    const canResolve = existing.authorId === actor.id || (access?.roles.has('reviewer') ?? false);
    if (!canResolve) {
      return { success: false, error: 'Only the author, a reviewer, or an admin can resolve this comment.' };
    }

    const updated = await prisma.nodeComment.update({
      where: { id: commentId },
      data: { resolvedAt: resolved ? new Date() : null },
      include: { author: { select: { name: true, githubLogin: true } } },
    });

    return { success: true, data: toNodeCommentDTO(updated) };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'resolveCommentCore') };
  }
}
