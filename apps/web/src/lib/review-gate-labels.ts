// Shared between curate/page.tsx and view/page.tsx -- both render the same ReviewGatePanel
// header, so the i18n key wiring lives here once instead of copy-pasted per page.
import type { getTranslations } from 'next-intl/server';
import type { ReviewGateLabels } from '@/components/review-gate-panel';

export function buildReviewGateLabels(t: Awaited<ReturnType<typeof getTranslations<'ReviewGate'>>>): ReviewGateLabels {
  return {
    badgeDraft: t('badgeDraft'),
    badgeReview: t('badgeReview'),
    badgeApproved: t('badgeApproved'),
    submitButton: t('submitButton'),
    approveButton: t('approveButton'),
    rejectButton: t('rejectButton'),
    reopenButton: t('reopenButton'),
    rejectNotePlaceholder: t('rejectNotePlaceholder'),
    rejectConfirmButton: t('rejectConfirmButton'),
    rejectCancelButton: t('rejectCancelButton'),
    reopenNotePlaceholder: t('reopenNotePlaceholder'),
    reopenConfirmButton: t('reopenConfirmButton'),
    submitting: t('submitting'),
    timelineShow: t('timelineShow'),
    timelineHide: t('timelineHide'),
    timelineEmpty: t('timelineEmpty'),
    eventSubmit: t('eventSubmit'),
    eventApprove: t('eventApprove'),
    eventReject: t('eventReject'),
    eventReopen: t('eventReopen'),
    eventViaAgent: t('eventViaAgent'),
    submitBlocked: t('submitBlocked'),
    // .raw(): keeps the `{complete}`/`{total}`/`{notWritten}`/`{notAnchored}` placeholders
    // intact -- the panel fills them client-side with formatMessage, same pattern as
    // design-manager's own .raw() interpolated strings.
    submitNeedsAck: t.raw('submitNeedsAck'),
    submitAckLabel: t('submitAckLabel'),
    submitAckConfirm: t('submitAckConfirm'),
    errorSubmitBlocked: t('errorSubmitBlocked'),
    errorSubmitNeedsAck: t('errorSubmitNeedsAck'),
    brokenRefsWarning: t.raw('brokenRefsWarning'),
    agentConfirmedNote: t.raw('agentConfirmedNote'),
    designsChangedNote: t.raw('designsChangedNote'),
    memberOfChangeRequest: t.raw('memberOfChangeRequest'),
    openChangeRequest: t.raw('openChangeRequest'),
  };
}
