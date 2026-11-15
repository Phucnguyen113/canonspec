// Whether a screen may be handed to a reviewer (2026-09-23-eval-remediation, phase 1).
// The eval found a 0/20 screen submitted, approved-able and therefore lockable with nothing on
// it. This decides, from the same counts the screen list already shows, one of three answers --
// the caller (review-core.ts) enforces it and the panel explains it; neither re-derives it.
import type { ScreenCompletenessCounts } from './completeness';

export type SubmitVerdict = 'ready' | 'needs-ack' | 'blocked';

export interface SubmitReadiness {
  verdict: SubmitVerdict;
  totalItems: number;
  completeItems: number;
  notWritten: number;
  notAnchorConfirmed: number;
  unassignedSection: number;
  // Informational: anchors an agent confirmed that no person has checked. Never affects verdict.
  agentConfirmedAnchors: number;
  // Informational: designs changed, removed or added since the screen's latest approval (design
  // history). Shown to the submitter and reviewer; never affects verdict.
  designsChangedSinceApproval: number;
}

// Error tokens, same shape as 'stale_fingerprint': the core returns them, each surface maps them.
export const SUBMIT_BLOCKED_ERROR = 'submit_blocked';
export const SUBMIT_NEEDS_ACK_ERROR = 'submit_needs_ack';

export function assessSubmitReadiness(counts: ScreenCompletenessCounts, agentConfirmedAnchors = 0, designsChangedSinceApproval = 0): SubmitReadiness {
  const base = {
    totalItems: counts.totalItems,
    completeItems: counts.completeItems,
    notWritten: counts.notWritten,
    notAnchorConfirmed: counts.notAnchorConfirmed,
    unassignedSection: counts.unassignedSection,
    agentConfirmedAnchors,
    designsChangedSinceApproval,
  };
  // Nothing to review: a reviewer approving this would lock an empty screen.
  if (counts.totalItems === 0 || counts.notWritten === counts.totalItems) return { verdict: 'blocked', ...base };
  // Partial is allowed (teams do submit at ~90%), but never without the submitter saying so.
  if (counts.completeItems < counts.totalItems) return { verdict: 'needs-ack', ...base };
  return { verdict: 'ready', ...base };
}
