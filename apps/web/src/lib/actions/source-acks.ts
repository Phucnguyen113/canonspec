'use server';

// The source page's "seen" buttons (design 2026-12-22-spec-rewrite §11): a person with the editor
// role marks acks reviewed. No MCP tool does this: the agent that wrote an ack does not review it.
import { revalidatePath } from 'next/cache';
import { tryAuthorize } from '@/lib/project-access';
import { withUsage } from '@/lib/usage/with-usage';
import { prisma } from '@/lib/prisma';
import { markSourceAcksReviewed } from '@/lib/reading/ack';
import { ACK_IDS_MAX } from '@/lib/reading/ack-limit';
import { BusinessError } from '@/lib/spec-write/errors';

// A Server Action is an HTTP endpoint: its arguments are whatever the request holds.
const isId = (v: unknown): v is string => typeof v === 'string' && v !== '';
const BAD_REQUEST = 'Invalid request.';

export const markSourceAcksReviewedAction = withUsage('markSourceAcksReviewedAction', async (projectId: string, ackIds: string[]): Promise<{ reviewed: number } | { error: string }> => {
  if (!isId(projectId) || !Array.isArray(ackIds) || !ackIds.length || ackIds.length > ACK_IDS_MAX || !ackIds.every(isId)) return { error: BAD_REQUEST };
  const auth = await tryAuthorize({ projectId }, ['editor']);
  if (!auth.ok) return { error: auth.error };
  try {
    const { reviewed } = await prisma.$transaction((tx) => markSourceAcksReviewed(tx, auth.user, { projectId, ackIds }));
    revalidatePath(`/[locale]/projects/${projectId}/source`, 'page');
    return { reviewed: reviewed.length };
  } catch (e) {
    // The core's only refusal is an unknown id, worded for agents.
    if (e instanceof BusinessError) return { error: 'Some of these items no longer exist. Reload the page.' };
    throw e;
  }
});
