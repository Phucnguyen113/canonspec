'use client';

// Screen-level review-gate badge + transition buttons + timeline (Phase 5,
// 2026-08-13-audit-collaboration). Shown in both the curate and view headers -- the actual
// gate is server-side (transitionScreenStatus's conditional write); this only offers the
// buttons a given role/status combination could actually use, same "UI hides what the
// server would reject anyway" posture as AuthoringBoard's canMutate.
import { useState, type ReactNode } from 'react';
import { MEMBER_OF_CHANGE_REQUEST_PATTERN, resolveReviewTransition, SUBMIT_BLOCKED_ERROR, SUBMIT_NEEDS_ACK_ERROR, type ProjectRole, type ReviewAction, type SubmitReadiness, type SubmitVerdict } from '@canonspec/shared';
import { transitionScreenStatus } from '@/lib/actions/review';
import type { ReviewEventDTO } from '@/lib/review-dto';
import { formatMessage } from '@/lib/format-message';
import { useLocale } from 'next-intl';
import { Link } from '@/i18n/navigation';
import { formatDateTime } from '@/lib/format-date';

const REVIEW_ACTIONS: ReviewAction[] = ['submit', 'approve', 'reject', 'reopen'];

export type ReviewGateLabels = Record<
  | 'badgeDraft'
  | 'badgeReview'
  | 'badgeApproved'
  | 'submitButton'
  | 'approveButton'
  | 'rejectButton'
  | 'reopenButton'
  | 'rejectNotePlaceholder'
  | 'rejectConfirmButton'
  | 'rejectCancelButton'
  | 'reopenNotePlaceholder'
  | 'reopenConfirmButton'
  | 'submitting'
  | 'timelineShow'
  | 'timelineHide'
  | 'timelineEmpty'
  | 'eventSubmit'
  | 'eventApprove'
  | 'eventReject'
  | 'eventReopen'
  | 'eventViaAgent'
  | 'submitBlocked'
  | 'submitNeedsAck'
  | 'submitAckLabel'
  | 'submitAckConfirm'
  | 'errorSubmitBlocked'
  | 'errorSubmitNeedsAck'
  | 'brokenRefsWarning'
  | 'agentConfirmedNote'
  | 'designsChangedNote'
  | 'memberOfChangeRequest'
  | 'openChangeRequest',
  string
>;

const BADGE_LABEL_KEY = { draft: 'badgeDraft', review: 'badgeReview', approved: 'badgeApproved' } as const;
const BADGE_CLASS = { draft: 'tag-neutral', review: 'tag-warning', approved: 'tag-positive' } as const;
const EVENT_LABEL_KEY: Record<string, keyof ReviewGateLabels> = {
  submit: 'eventSubmit',
  approve: 'eventApprove',
  reject: 'eventReject',
  reopen: 'eventReopen',
};
const BUTTON_LABEL_KEY: Record<ReviewAction, keyof ReviewGateLabels> = {
  submit: 'submitButton',
  approve: 'approveButton',
  reject: 'rejectButton',
  reopen: 'reopenButton',
};

/** A refusal because the subject belongs to a change request reads as a localized sentence with a
 * link to the CR; any other error stays the server's text. */
function ErrorLine({ error, labels, changeRequestHref }: { error: string; labels: ReviewGateLabels; changeRequestHref?: string }) {
  const code = error.match(MEMBER_OF_CHANGE_REQUEST_PATTERN)?.[1];
  if (!code) return <p className="text-sm text-danger-text">{error}</p>;
  return (
    <p className="text-sm text-danger-text">
      {formatMessage(labels.memberOfChangeRequest, { code })}
      {changeRequestHref && (
        <>
          {' '}
          <Link href={changeRequestHref} className="link">
            {formatMessage(labels.openChangeRequest, { code })}
          </Link>
        </>
      )}
    </p>
  );
}

function actorLabel(event: Pick<ReviewEventDTO, 'actorName' | 'actorGithubLogin' | 'actorId'>): string {
  return event.actorGithubLogin ?? event.actorName ?? event.actorId;
}

export function ReviewGatePanel({
  screenId,
  transition,
  gate,
  projectRoles,
  initialStatus,
  initialEvents,
  labels,
  submitReadiness,
  brokenRefCount,
  changeRequestHref,
  reopenNote = 'optional',
}: {
  /** Required unless `transition` is given (screen callers). */
  screenId?: string;
  /** Drives a non-screen subject (flow, overview); defaults to the screen transition. */
  transition?: (
    action: ReviewAction,
    note?: string,
    acknowledgeIncomplete?: boolean,
  ) => Promise<{ success: true; data: { status: string; event: ReviewEventDTO } } | { success: false; error: string }>;
  /** Replaces the per-screen readiness copy/verdict for non-screen subjects. */
  gate?: {
    verdict: SubmitVerdict;
    needsAckText: string;
    /** Rendered under needsAckText in the confirm box, e.g. the broken steps and unapproved
     * screens a flow submit is about to acknowledge. */
    needsAckDetails?: ReactNode;
    blockedText: string;
    /** Replaces labels.submitAckLabel (the confirm-box checkbox text). */
    ackLabel?: string;
    /** Replaces labels.errorSubmitBlocked when the server answers SUBMIT_BLOCKED_ERROR. */
    blockedError?: string;
  } | null;
  projectRoles: ProjectRole[];
  initialStatus: string;
  initialEvents: ReviewEventDTO[];
  labels: ReviewGateLabels;
  submitReadiness: SubmitReadiness | null;
  /** Broken spec references on the screen: a warning next to Submit, never a block. */
  brokenRefCount?: number;
  /** The CR page of the change request holding this subject: the refusal "this is part of CR-n" links to it. */
  changeRequestHref?: string;
  /** Reopening makes a change request whose reason is the note: required on a team server. */
  reopenNote?: 'required' | 'optional';
}) {
  const appLocale = useLocale();
  const [status, setStatus] = useState(initialStatus);
  const [events, setEvents] = useState(initialEvents);
  const [pending, setPending] = useState<ReviewAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [rejectNote, setRejectNote] = useState('');
  const [reopening, setReopening] = useState(false);
  const [reopenText, setReopenText] = useState('');
  const [showTimeline, setShowTimeline] = useState(false);
  const [confirmingSubmit, setConfirmingSubmit] = useState(false);
  const [ack, setAck] = useState(false);

  const verdict = gate ? gate.verdict : submitReadiness?.verdict;

  const availableActions = REVIEW_ACTIONS.filter((action) => {
    const rule = resolveReviewTransition(action, projectRoles);
    return rule != null && rule.from === status;
  });

  async function runTransition(action: ReviewAction, note?: string, acknowledgeIncomplete?: boolean) {
    setPending(action);
    setError(null);
    const result = transition ? await transition(action, note, acknowledgeIncomplete) : await transitionScreenStatus(screenId!, action, note, acknowledgeIncomplete);
    setPending(null);
    if (!result.success) {
      // A stale submitReadiness prop (computed at page load) can be more optimistic than the
      // server's own re-check -- when that happens, open the same confirm box the button would
      // have opened had the prop been current, instead of just reporting the error text.
      if (result.error === SUBMIT_NEEDS_ACK_ERROR) {
        setConfirmingSubmit(true);
        return;
      }
      setError(result.error === SUBMIT_BLOCKED_ERROR ? (gate?.blockedError ?? labels.errorSubmitBlocked) : result.error);
      return;
    }
    setStatus(result.data.status);
    setEvents((prev) => [result.data.event, ...prev]);
    setRejecting(false);
    setRejectNote('');
    setReopening(false);
    setReopenText('');
    setConfirmingSubmit(false);
    setAck(false);
  }

  const badgeKey = BADGE_LABEL_KEY[status as keyof typeof BADGE_LABEL_KEY] ?? 'badgeDraft';
  const badgeClass = BADGE_CLASS[status as keyof typeof BADGE_CLASS] ?? 'tag-neutral';

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`tag ${badgeClass}`}>{labels[badgeKey]}</span>

        {availableActions.map((action) =>
          action === 'submit' ? (
            <button
              key={action}
              type="button"
              disabled={pending != null || verdict === 'blocked'}
              title={verdict === 'blocked' ? (gate ? gate.blockedText : labels.submitBlocked) : undefined}
              onClick={() => (verdict === 'needs-ack' ? setConfirmingSubmit(true) : runTransition('submit'))}
              className="btn btn-sm btn-outline"
            >
              {pending === 'submit' ? labels.submitting : labels.submitButton}
            </button>
          ) : action === 'reject' ? (
            <button
              key={action}
              type="button"
              disabled={pending != null}
              onClick={() => {
                setError(null);
                setRejecting(true);
              }}
              className="btn btn-sm btn-danger"
            >
              {labels.rejectButton}
            </button>
          ) : action === 'reopen' && reopenNote === 'required' ? (
            <button
              key={action}
              type="button"
              disabled={pending != null}
              onClick={() => {
                setError(null);
                setReopening(true);
              }}
              className="btn btn-sm btn-outline"
            >
              {labels.reopenButton}
            </button>
          ) : (
            <button
              key={action}
              type="button"
              disabled={pending != null}
              onClick={() => runTransition(action)}
              className={`btn btn-sm ${action === 'approve' ? 'btn-primary' : 'btn-outline'}`}
            >
              {pending === action ? labels.submitting : labels[BUTTON_LABEL_KEY[action]]}
            </button>
          ),
        )}

        <button type="button" onClick={() => setShowTimeline((v) => !v)} className="btn btn-sm btn-ghost">
          {showTimeline ? labels.timelineHide : labels.timelineShow}
        </button>
      </div>

      {rejecting && (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-2/50 p-3">
          <textarea
            value={rejectNote}
            onChange={(e) => setRejectNote(e.target.value)}
            placeholder={labels.rejectNotePlaceholder}
            rows={2}
            autoFocus
            className="input"
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending != null || !rejectNote.trim()}
              onClick={() => runTransition('reject', rejectNote)}
              className="btn btn-sm btn-danger"
            >
              {pending === 'reject' ? labels.submitting : labels.rejectConfirmButton}
            </button>
            <button
              type="button"
              onClick={() => {
                setRejecting(false);
                setRejectNote('');
              }}
              className="btn btn-sm btn-ghost"
            >
              {labels.rejectCancelButton}
            </button>
          </div>
        </div>
      )}

      {reopening && reopenNote === 'required' && (
        <div className="flex flex-col gap-2 rounded-md border border-line bg-surface-2/50 p-3">
          <textarea
            value={reopenText}
            onChange={(e) => setReopenText(e.target.value)}
            placeholder={labels.reopenNotePlaceholder}
            rows={2}
            autoFocus
            className="input"
          />
          <div className="flex gap-2">
            <button
              type="button"
              disabled={pending != null || (reopenNote === 'required' && !reopenText.trim())}
              onClick={() => runTransition('reopen', reopenText.trim() || undefined)}
              className="btn btn-sm btn-primary"
            >
              {pending === 'reopen' ? labels.submitting : labels.reopenConfirmButton}
            </button>
            <button
              type="button"
              onClick={() => {
                setReopening(false);
                setReopenText('');
              }}
              className="btn btn-sm btn-ghost"
            >
              {labels.rejectCancelButton}
            </button>
          </div>
        </div>
      )}

      {availableActions.includes('submit') && verdict === 'blocked' && (
        <p className="text-sm text-warning-text">{gate ? gate.blockedText : labels.submitBlocked}</p>
      )}
      {availableActions.includes('submit') && (brokenRefCount ?? 0) > 0 && (
        <p className="text-sm text-warning-text">{formatMessage(labels.brokenRefsWarning, { count: brokenRefCount ?? 0 })}</p>
      )}

      {/* Informational, never a block: the review banner shows the same designs to the reviewer. */}
      {availableActions.includes('submit') && (submitReadiness?.designsChangedSinceApproval ?? 0) > 0 && (
        <p className="text-sm text-ink-muted">
          {formatMessage(labels.designsChangedNote, { count: submitReadiness!.designsChangedSinceApproval })}
        </p>
      )}

      {(submitReadiness?.agentConfirmedAnchors ?? 0) > 0 && (
        <p className="text-sm text-ink-muted">
          {formatMessage(labels.agentConfirmedNote, { count: submitReadiness!.agentConfirmedAnchors })}
        </p>
      )}

      {confirmingSubmit && (gate || submitReadiness) && (
        <div className="flex flex-col gap-2 rounded-md border border-accent bg-accent-soft p-3 text-sm">
          <p>
            {gate
              ? gate.needsAckText
              : formatMessage(labels.submitNeedsAck, {
                  complete: submitReadiness!.completeItems,
                  total: submitReadiness!.totalItems,
                  notWritten: submitReadiness!.notWritten,
                  notAnchored: submitReadiness!.notAnchorConfirmed,
                  noSection: submitReadiness!.unassignedSection,
                })}
          </p>
          {gate?.needsAckDetails}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
            {gate?.ackLabel ?? labels.submitAckLabel}
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!ack || pending != null}
              onClick={() => runTransition('submit', undefined, true)}
              className="btn btn-sm btn-primary"
            >
              {pending === 'submit' ? labels.submitting : labels.submitAckConfirm}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmingSubmit(false);
                setAck(false);
              }}
              className="btn btn-sm btn-ghost"
            >
              {labels.rejectCancelButton}
            </button>
          </div>
        </div>
      )}

      {error && <ErrorLine error={error} labels={labels} changeRequestHref={changeRequestHref} />}

      {showTimeline &&
        (events.length === 0 ? (
          <p className="text-sm text-ink-muted">{labels.timelineEmpty}</p>
        ) : (
          <ul className="flex flex-col gap-1.5 rounded-md border border-line bg-surface-2/50 p-3 text-sm">
            {events.map((event) => (
              <li key={event.id} className="flex flex-col">
                <span>
                  <span className="font-medium">{actorLabel(event)}</span>{' '}
                  {labels[EVENT_LABEL_KEY[event.action] ?? 'eventSubmit']}{' '}
                  {event.via === 'agent' && (
                    <>
                      <span className="text-ink-faint">{labels.eventViaAgent}</span>{' '}
                    </>
                  )}
                  <span className="text-ink-faint">{formatDateTime(event.createdAt, appLocale)}</span>
                </span>
                {event.note && <span className="text-ink-muted italic">“{event.note}”</span>}
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
