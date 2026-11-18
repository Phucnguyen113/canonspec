// approve_screen's core (2026-11-18-agent-reopen-screen, local mode only): draft -> review ->
// approved as two agent-attributed review events, each through transitionScreenStatusCore so the
// role matrix, readiness gate and fingerprint gate all apply. The caller's role gate is the MCP
// tool's; this core adds none. If approve fails after submit succeeded, the screen stays in review.
import 'server-only';
import type { SessionUser } from '@/lib/auth-guard';
import type { ActionResult } from './action-result';
import { transitionScreenStatusCore } from './review-core';

export const APPROVE_AFTER_SUBMIT_FAILED = 'approve-after-submit-failed';

export async function approveScreenByAgentCore(
  actor: SessionUser,
  screenId: string,
  opts: { expectedFingerprint: string; acknowledgeIncomplete?: boolean; note?: string },
): Promise<ActionResult<{ status: string; newFingerprint: string }>> {
  const submit = await transitionScreenStatusCore(actor, screenId, 'submit', opts.note, {
    expectedFingerprint: opts.expectedFingerprint,
    acknowledgeIncomplete: opts.acknowledgeIncomplete,
    via: 'agent',
  });
  if (!submit.success) return submit;
  if (!submit.data.newFingerprint) return { success: false, error: APPROVE_AFTER_SUBMIT_FAILED };

  const approve = await transitionScreenStatusCore(actor, screenId, 'approve', undefined, {
    expectedFingerprint: submit.data.newFingerprint,
    via: 'agent',
  });
  if (!approve.success || !approve.data.newFingerprint) return { success: false, error: APPROVE_AFTER_SUBMIT_FAILED };
  return { success: true, data: { status: approve.data.status, newFingerprint: approve.data.newFingerprint } };
}
