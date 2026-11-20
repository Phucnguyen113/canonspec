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
import type { MemberTarget } from '@/lib/change-request/members';
import { beforeSubjectTransition, type ChangeRequestContext } from '@/lib/change-request/subject-hook';
import type { ActionResult } from './action-result';
import { BusinessError, classifySpecWriteError } from './errors';
import { ensureScreenBaselineInTx, recordScreenStatusEventInTx, type ScreenStatusEventKind } from '@/lib/screen-versions/record';

export type { ChangeRequestContext };

export interface ReviewSubject {
  projectId: string;
  /** Set for a screen subject: its transition publishes review.changed on that screen's room. */
  screenId?: string;
  /** Set for screen / flow / overview subjects: the transition goes through the change request
   * hook (change-request/subject-hook.ts). `lock` must then take the subject's row lock. */
  memberTarget?: MemberTarget;
  staleMessage: string;
  logContext: string;
  lock?(tx: PrismaTx): Promise<void>;
  /** A fingerprint-gating wrap requires `lock` to have taken the row lock first (fingerprint-gate.ts precondition). */
  wrap?<T>(tx: PrismaTx, body: () => Promise<T>): Promise<{ data: T; newFingerprint?: string }>;
  readStatus(tx: PrismaTx): Promise<string | null>;
  readinessVerdict(tx: PrismaTx): Promise<SubmitVerdict | null>;
  setStatus(tx: PrismaTx, from: string, to: string): Promise<number>;
  /** `changeRequestId`: the CR this transition belongs to (stamped on the event), or null. */
  recordEvent(tx: PrismaTx, actorId: string, action: ReviewAction, note: string | null, changeRequestId: string | null): Promise<ReviewEventDTO>;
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

export class StaleTransitionError extends Error {}
export class SubmitGateError extends Error {}

export interface ReviewTransitionOptions {
  acknowledgeIncomplete?: boolean;
  via?: 'ui' | 'agent';
  /** Set only by the change request core: the CR decided this transition, stamp its id. */
  changeRequest?: ChangeRequestContext;
  /** Set only by the change request core for a system re-approval (cancel, remove member) of
   * content that is unchanged since it was approved: today's readiness rules do not re-gate it. */
  skipReadiness?: boolean;
}

/** Body of transitionReviewSubject, inside a caller's transaction. Throws on refusal
 * (StaleTransitionError, SubmitGateError, BusinessError); the caller's transaction rolls back.
 * Order: role + note rule -> Screen row lock + version baseline (screens) -> subject lock ->
 * status check -> change request hook -> readiness (submit) -> conditional status update -> event
 * -> realtime publish -> screen-version status event (screens). */
export async function runReviewTransitionInTx(
  tx: PrismaTx,
  actor: SessionUser,
  roles: Iterable<string>,
  subject: ReviewSubject,
  action: ReviewAction,
  note: string | null | undefined,
  options: ReviewTransitionOptions = {},
): Promise<ReviewTransitionData> {
  const rule = resolveReviewTransition(action, roles);
  if (!rule) throw new BusinessError('Your role does not allow this transition.');
  const trimmedNote = note?.trim() || null;
  if (rule.noteRequired && !trimmedNote) throw new BusinessError('A note is required to reject.');
  const via = options.via ?? 'ui';

  // Screens: take the Screen row FOR UPDATE first (with the version baseline), so setStatus's
  // UPDATE below never has to upgrade a weaker row lock, and the lock order is Screen first
  // on every path (subject.lock may take a Project share lock).
  const now = new Date();
  if (subject.screenId) await ensureScreenBaselineInTx(tx, subject.screenId, now);
  if (subject.lock) await subject.lock(tx);
  const body = async () => {
    // Status before anything else: a subject that already left `rule.from` is a stale case even
    // when it is also incomplete (see review-core.ts for the full argument) or held by a CR.
    if ((await subject.readStatus(tx)) !== rule.from) throw new StaleTransitionError(subject.staleMessage);
    const changeRequestId = subject.memberTarget
      ? await beforeSubjectTransition(tx, actor, subject.memberTarget, action, trimmedNote, via, options.changeRequest)
      : (options.changeRequest?.changeRequestId ?? null);
    if (action === 'submit' && !options.skipReadiness) {
      const verdict = await subject.readinessVerdict(tx);
      if (verdict === 'blocked') throw new SubmitGateError(SUBMIT_BLOCKED_ERROR);
      if (verdict === 'needs-ack' && !options.acknowledgeIncomplete) throw new SubmitGateError(SUBMIT_NEEDS_ACK_ERROR);
    }
    if ((await subject.setStatus(tx, rule.from, rule.to)) !== 1) throw new StaleTransitionError(subject.staleMessage);
    const event = await subject.recordEvent(tx, actor.id, action, trimmedNote, changeRequestId);
    if (subject.screenId) {
      await publishScreenEvent(tx, { projectId: subject.projectId, screenId: subject.screenId, kind: 'review.changed', actor: { userId: actor.id, via } });
    }
    return { status: rule.to, event };
  };
  const { data, newFingerprint } = subject.wrap ? await subject.wrap(tx, body) : { data: await body(), newFingerprint: undefined };
  // Screens only: the status move closes the screen's latest version (no new version -- a
  // status is not spec content). The Screen row is already locked above.
  if (subject.screenId) {
    await recordScreenStatusEventInTx(tx, subject.screenId, { kind: statusEventKind(rule.from, rule.to), actorId: actor.id, note: trimmedNote, now });
  }
  return newFingerprint === undefined ? data : { ...data, newFingerprint };
}

export async function transitionReviewSubject(
  actor: SessionUser,
  subject: ReviewSubject,
  action: ReviewAction,
  note: string | undefined,
  options: { acknowledgeIncomplete?: boolean; via?: 'ui' | 'agent' } = {},
): Promise<ActionResult<ReviewTransitionData>> {
  try {
    const access = await getProjectAccess(actor, subject.projectId);
    const roles = access?.roles ?? [];
    const data = await prisma.$transaction(
      (tx) => runReviewTransitionInTx(tx, actor, roles, subject, action, note, options),
      subject.transactionTimeoutMs !== undefined ? { timeout: subject.transactionTimeoutMs } : undefined,
    );
    return { success: true, data };
  } catch (err) {
    if (err instanceof SubmitGateError || err instanceof StaleTransitionError) return { success: false, error: err.message };
    return { success: false, error: classifySpecWriteError(err, subject.logContext) };
  }
}
