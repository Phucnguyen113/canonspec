'use client';

import type { ProjectRole, ReviewAction, SubmitVerdict } from '@canonspec/shared';
import { useRouter } from '@/i18n/navigation';
import { ReviewGatePanel, type ReviewGateLabels } from '@/components/review-gate-panel';
import { transitionOverviewStatus } from '@/lib/actions/project-overview';
import type { ReviewEventDTO } from '@/lib/review-dto';

export function OverviewReview({
  projectId,
  projectRoles,
  initialStatus,
  initialEvents,
  labels,
  verdict,
  blockedText,
  ackLabel,
  blockedError,
  changeRequestHref,
  reopenNote,
}: {
  projectId: string;
  projectRoles: ProjectRole[];
  initialStatus: string;
  initialEvents: ReviewEventDTO[];
  labels: ReviewGateLabels;
  verdict: SubmitVerdict;
  blockedText: string;
  ackLabel: string;
  blockedError: string;
  /** Set when a change request holds this subject (the refusal links to it). */
  changeRequestHref?: string;
  reopenNote?: 'required' | 'optional';
}) {
  const router = useRouter();
  // Refresh after a transition so the sibling editor sees the new status (locks on approve).
  async function transition(action: ReviewAction, note?: string, ack?: boolean) {
    const result = await transitionOverviewStatus(projectId, action, note, ack);
    if (result.success) router.refresh();
    return result;
  }
  return (
    <ReviewGatePanel
      transition={transition}
      gate={{ verdict, needsAckText: '', blockedText, ackLabel, blockedError }}
      projectRoles={projectRoles}
      initialStatus={initialStatus}
      initialEvents={initialEvents}
      labels={labels}
      submitReadiness={null}
      changeRequestHref={changeRequestHref}
      reopenNote={reopenNote}
    />
  );
}
