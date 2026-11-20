'use server';

// Review-gate transitions (Phase 5, 2026-08-13-audit-collaboration): draft -> review ->
// approved, with reject bouncing back to draft and maintainer-only reopen off approved. Delegates
// to spec-write/review-core.ts (2026-08-27-mcp-write-tools, phase 2) -- see that file's header
// for the race-safety argument (conditional updateMany, no assertScreenEditable).
import { revalidatePath } from 'next/cache';
import type { ReviewAction } from '@canonspec/shared';
import { tryAuthorize } from '@/lib/project-access';
import { transitionScreenStatusCore } from '@/lib/spec-write/review-core';
import type { ReviewEventDTO } from '@/lib/review-dto';
import { reopenNoteError } from '@/lib/reopen-note';
import { withUsage } from '@/lib/usage/with-usage';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export const transitionScreenStatus = withUsage('transitionScreenStatus', async (
  screenId: string,
  action: ReviewAction,
  note?: string,
  acknowledgeIncomplete?: boolean,
): Promise<ActionResult<{ status: string; event: ReviewEventDTO }>> => {
  const auth = await tryAuthorize({ screenId });
  if (!auth.ok) return { success: false, error: auth.error };
  const noteError = reopenNoteError(action, note);
  if (noteError) return { success: false, error: noteError };
  const result = await transitionScreenStatusCore(auth.user, screenId, action, note, { acknowledgeIncomplete });
  if (!result.success) return result;
  revalidatePath('/', 'layout');
  return { success: true, data: { status: result.data.status, event: result.data.event } };
});
