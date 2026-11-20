// The review-gate state machine, independent of what is being reviewed (2026-10-07
// project-flows-overview). Extracted from review-core.ts's transitionScreenStatusCore so a
// screen, a flow and the project overview share ONE implementation of the role table, the
// note rule, the readiness gate and the race-safe conditional update -- two copies would drift.
// What differs per subject (row lock, fingerprint gate, which table holds the status and the
// events, how readiness is computed) comes in through ReviewSubject. The race argument is the
// one documented in review-core.ts: updateMany(where status = rule.from) + affected-rows check.
import 'server-only';
import { prisma, type PrismaTx } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import { publishScreenEvent } from '@/lib/realtime/publish';
import { getProjectAccess } from '@/lib/project-access';
import { resolveReviewTransition, SUBMIT_BLOCKED_ERROR, SUBMIT_NEEDS_ACK_ERROR, type ReviewAction, type SubmitVerdict } from '@canonspec/shared';
import type { ReviewEventDTO } from '@/lib/review-dto';
import type { ActionResult } from './action-result';
import { classifySpecWriteError } from './errors';
import { ensureScreenBaselineInTx, recordScreenStatusEventInTx, type ScreenStatusEventKind } from '@/lib/screen-versions/record';

export interface ReviewSubject {
  projectId: string;
  /** Set for a screen subject: its transition publishes review.changed on that screen's room. */
  screenId?: string;
  staleMessage: string;
  logContext: string;
  lock?(tx: PrismaTx): Promise<void>;
  /** A fingerprint-gating wrap requires `lock` to have taken the row lock first (fingerprint-gate.ts precondition). */
  wrap?<T>(tx: PrismaTx, body: () => Promise<T>): Promise<{ data: T; newFingerprint?: string }>;
  readStatus(tx: PrismaTx): Promise<string | null>;
  readinessVerdict(tx: PrismaTx): Promise<SubmitVerdict | null>;
  setStatus(tx: PrismaTx, from: string, to: string): Promise<number>;
  recordEvent(tx: PrismaTx, actorId: string, action: ReviewAction, note: string | null): Promise<ReviewEventDTO>;
  /** Interactive-transaction timeout (ms) when recordEvent does per-design work; Prisma's 5 s default otherwise. */
  transactionTimeoutMs?: number;
}

export interface ReviewTransitionData {
  status: string;
  event: ReviewEventDTO;
  newFingerprint?: string;
}

/** The screen-version event a status move records: into review is a submit, out of review back
 * to draft a reject, out of approved back to draft a reopen. */
function statusEventKind(from: string, to: string): ScreenStatusEventKind {
  if (to === 'review') return 'submitted';
  if (to === 'approved') return 'approved';
  return from === 'approved' ? 'reopened' : 'rejected';
}

class StaleTransitionError extends Error {}
class SubmitGateError extends Error {}

export async function transitionReviewSubject(
  actor: SessionUser,
  subject: ReviewSubject,
  action: ReviewAction,
  note: string | undefined,
  options: { acknowledgeIncomplete?: boolean; via?: 'ui' | 'agent' } = {},
): Promise<ActionResult<ReviewTransitionData>> {
  try {
    const access = await getProjectAccess(actor, subject.projectId);
    const rule = resolveReviewTransition(action, access?.roles ?? []);
    if (!rule) return { success: false, error: 'Your role does not allow this transition.' };
    const trimmedNote = note?.trim() || null;
    if (rule.noteRequired && !trimmedNote) return { success: false, error: 'A note is required to reject.' };

    const { data, newFingerprint } = await prisma.$transaction(async (tx): Promise<{ data: { status: string; event: ReviewEventDTO }; newFingerprint?: string }> => {
      // Screens: take the Screen row FOR UPDATE first (with the version baseline), so setStatus's
      // UPDATE below never has to upgrade a weaker row lock, and the lock order is Screen first
      // on every path (subject.lock may take a Project share lock).
      const now = new Date();
      if (subject.screenId) await ensureScreenBaselineInTx(tx, subject.screenId, now);
      if (subject.lock) await subject.lock(tx);
      const body = async () => {
        if (action === 'submit') {
          // Status before readiness: a subject that already left `rule.from` is a stale case even
          // when it is also incomplete (see review-core.ts for the full argument).
          if ((await subject.readStatus(tx)) !== rule.from) throw new StaleTransitionError(subject.staleMessage);
          const verdict = await subject.readinessVerdict(tx);
          if (verdict === 'blocked') throw new SubmitGateError(SUBMIT_BLOCKED_ERROR);
          if (verdict === 'needs-ack' && !options.acknowledgeIncomplete) throw new SubmitGateError(SUBMIT_NEEDS_ACK_ERROR);
        }
        if ((await subject.setStatus(tx, rule.from, rule.to)) !== 1) throw new StaleTransitionError(subject.staleMessage);
        const event = await subject.recordEvent(tx, actor.id, action, trimmedNote);
        if (subject.screenId) {
          await publishScreenEvent(tx, { projectId: subject.projectId, screenId: subject.screenId, kind: 'review.changed', actor: { userId: actor.id, via: options.via ?? 'ui' } });
        }
        return { status: rule.to, event };
      };
      const result = subject.wrap ? await subject.wrap(tx, body) : { data: await body() };
      // Screens only: the status move closes the screen's latest version (no new version -- a
      // status is not spec content). The Screen row is already locked above.
      if (subject.screenId) {
        await recordScreenStatusEventInTx(tx, subject.screenId, { kind: statusEventKind(rule.from, rule.to), actorId: actor.id, note: trimmedNote, now });
      }
      return result;
    }, subject.transactionTimeoutMs !== undefined ? { timeout: subject.transactionTimeoutMs } : undefined);
    return { success: true, data: { ...data, newFingerprint } };
  } catch (err) {
    if (err instanceof SubmitGateError || err instanceof StaleTransitionError) return { success: false, error: err.message };
    return { success: false, error: classifySpecWriteError(err, subject.logContext) };
  }
}
