// Extracted from lib/actions/review.ts's transitionScreenStatus (2026-08-27-mcp-write-tools,
// phase 2). Deliberately does NOT call assertScreenEditable -- that throws on an
// already-approved screen, but `reopen` legitimately transitions FROM approved (it's the one
// transition allowed to start there, since it's what makes the lock removable at all).
// Concurrency: a conditional `updateMany({where:{status: rule.from}})` + affected-rows check
// means whichever transaction's update commits first wins, and the loser's WHERE no longer
// matches (see the original action's own header comment for the full race argument). On top of
// that the core takes a raw `SELECT ... FOR UPDATE` row lock first -- NOT assertScreenEditable --
// so the fingerprint check (MCP callers supply `expectedFingerprint`), the change request hook
// and the conditional update run under a consistent, race-free view.
// submit is also gated on readiness (review-readiness.ts) -- read inside the transaction so
// the counts match the row being moved.
// Now a ReviewSubject over transitionReviewSubject (review-subject-core.ts), shared with flows/overview.
// Change requests (2026-11-20): the subject carries memberTarget, so reopen opens a one-member
// CR and later transitions mirror onto it (change-request/subject-hook.ts). That hook claims the
// screen as a member, which is why the row lock is now always taken.
import 'server-only';
import { prisma, type PrismaTx } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import type { ReviewAction } from '@canonspec/shared';
import { toReviewEventDTO, type ReviewEventDTO } from '@/lib/review-dto';
import type { ActionResult } from './action-result';
import { BusinessError, classifySpecWriteError } from './errors';
import { runFingerprintGatedMutation } from './fingerprint-gate';
import { AGENT_REOPEN_REFUSED_MESSAGE, effectiveAllowAgentReopen } from '@/lib/agent-reopen';
import { buildAgentSpecInput } from '@/lib/agent-spec/build-input';
import { recordScreenSnapshot } from '@/lib/agent-spec/snapshots';
import { backfillApprovedInTx, pinApprovalInTx, settleRevisionImages, stageApprovalBaselines, type RecordedRevision, type RevisionImage } from '@/lib/design-history/record';
import { viaOf } from '@/lib/realtime/publish';
import { loadSubmitReadiness } from './submit-readiness';
import { transitionReviewSubject, type ReviewSubject } from './review-subject-core';

export interface TransitionScreenStatusCoreData {
  status: string;
  event: ReviewEventDTO;
  newFingerprint?: string;
}

export type ScreenSubjectOptions = { expectedFingerprint?: string; via?: 'ui' | 'agent'; requireAgentReopenAllowed?: boolean };

/** The screen as a ReviewSubject. `baselines` are the design images staged before the transaction
 * (stageApprovalBaselines, for approve / reopen); `backfilled()` lists the revisions recorded from
 * them, for settleRevisionImages after the transaction. */
export function screenReviewSubject(
  screenId: string,
  projectId: string,
  options: ScreenSubjectOptions,
  baselines: Map<string, RevisionImage>,
): { subject: ReviewSubject; backfilled(): RecordedRevision[] } {
  let backfilled: RecordedRevision[] = [];
  const subject: ReviewSubject = {
    projectId,
    screenId,
    memberTarget: { kind: 'screen', targetId: screenId },
    staleMessage: 'This screen’s status has already changed. Reload and try again.',
    logContext: 'transitionScreenStatusCore',
    // Approve and reopen do per-design work (backfill, pin): same allowance as design ingest.
    transactionTimeoutMs: 20_000,
    lock: async (tx: PrismaTx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Screen" WHERE id = ${screenId} FOR UPDATE`;
      if (!rows[0]) throw new BusinessError('Screen not found');
      // The agent reopen switch, re-read under the project row lock: a maintainer turning it off
      // while this reopen is in flight must not be overtaken by it. NO KEY UPDATE, not SHARE: the
      // reopen goes on to allocate a CR number on this row, and two share-lockers upgrading would
      // deadlock.
      if (options.requireAgentReopenAllowed) {
        const project = await tx.$queryRaw<{ allowAgentReopen: boolean }[]>`SELECT "allowAgentReopen" FROM "Project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
        if (!project[0] || !effectiveAllowAgentReopen({ allowAgentReopen: project[0].allowAgentReopen })) {
          throw new BusinessError(AGENT_REOPEN_REFUSED_MESSAGE);
        }
      }
    },
    wrap: (tx, body) => runFingerprintGatedMutation(tx, screenId, options.expectedFingerprint, body),
    readStatus: async (tx) => (await tx.screen.findUnique({ where: { id: screenId }, select: { status: true } }))?.status ?? null,
    readinessVerdict: async (tx) => (await loadSubmitReadiness(screenId, tx))?.verdict ?? null,
    setStatus: async (tx, from, to) => (await tx.screen.updateMany({ where: { id: screenId, status: from }, data: { status: to } })).count,
    recordEvent: async (tx, actorId, act, n, changeRequestId) => {
      // Before the reopen event: the latest event is still the approve the backfill pins to.
      if (act === 'reopen') backfilled = await backfillApprovedInTx(tx, screenId, baselines);
      const event = await tx.reviewEvent.create({
        data: { screenId, actorId, action: act, note: n, via: options.via ?? 'ui', changeRequestId },
        include: { actor: { select: { name: true, githubLogin: true } } },
      });
      // setStatus already ran, so this input carries status 'approved'. The pinned row is the
      // baseline a later diff compares against.
      if (act === 'approve') {
        // A UI approve is the human sign-off: agent-confirmed anchors become human-confirmed
        // (note kept). An agent approve is not a human sign-off, so anchors stay as they are.
        // anchorConfirmedVia is not a fingerprint field, so this write needs no fingerprint gate.
        if (options.via !== 'agent') {
          await tx.node.updateMany({ where: { screenId, anchorConfirmedVia: 'agent' }, data: { anchorConfirmedVia: 'human' } });
        }
        const input = await buildAgentSpecInput(screenId, tx);
        if (input) await recordScreenSnapshot(tx, input, { pinned: true });
        backfilled = await pinApprovalInTx(tx, screenId, event, baselines);
      }
      return toReviewEventDTO(event);
    },
  };
  return { subject, backfilled: () => backfilled };
}

export async function transitionScreenStatusCore(
  actor: SessionUser,
  screenId: string,
  action: ReviewAction,
  note: string | undefined,
  options: ScreenSubjectOptions & { acknowledgeIncomplete?: boolean } = {},
): Promise<ActionResult<TransitionScreenStatusCoreData>> {
  let target: { projectId: string } | null;
  // Approve pins every design's newest revision (design history, spec §2). A design with none gets
  // a baseline copy of its image, which -- like every revision image -- is on disk before the
  // transaction and settled after it. Reopen backfills the same way, pinned to the approval it
  // reopens, so a screen approved before design history can be compared on its next review.
  let baselines = new Map<string, RevisionImage>();
  try {
    target = await prisma.screen.findUnique({ where: { id: screenId }, select: { projectId: true } });
    if (target && (action === 'approve' || action === 'reopen')) baselines = await stageApprovalBaselines(screenId);
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'transitionScreenStatusCore') };
  }
  if (!target) return { success: false, error: 'Screen not found' };
  const { subject, backfilled } = screenReviewSubject(screenId, target.projectId, options, baselines);
  const result = await transitionReviewSubject(actor, subject, action, note, { acknowledgeIncomplete: options.acknowledgeIncomplete, via: viaOf(options) });
  // A failed transition rolled the backfill back: its staged copies are only removed.
  if (baselines.size > 0) await settleRevisionImages([...baselines.values()], result.success ? backfilled() : []);
  return result;
}
