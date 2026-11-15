// What the "replace with new HTML" panel says about a replace (or its dry run): how many anchors
// each rule-B outcome touched, which items a person has to look at again, and whether anything
// needs review at all. Pure, so it is tested without rendering the panel.

type Facts = { text: string | null; itemType: string };

export interface ReplaceReport {
  reconcile: {
    kept: string[];
    demoted: { nodeId: string; before: Facts; after: Facts }[];
    stale: string[];
    rematched: string[];
    upgraded: { nodeId: string; anchorStatus: 'confirmed' | 'suggested'; before?: Facts; after?: Facts }[];
  }[];
  anchoring: { anchored: { nodeId: string }[] };
}

/** An item to look at again: old -> new text when it changed. */
export type ReviewItem = { nodeId: string; before?: string; after?: string };

export interface ReplaceSummaryCounts {
  kept: number;
  /** Moved onto their data-spec-id element and still confirmed. */
  upgradedConfirmed: number;
  stale: number;
  rematched: number;
  /** Newly anchored from data-spec-id (suggested). */
  anchored: number;
  /** Demoted, and upgraded to suggested. */
  review: ReviewItem[];
  needsReview: boolean;
  /** Anchors on the touched designs still suggested or stale after the operation (server count). */
  pendingReview: number;
}

const shown = (text: string | null) => text ?? '—';

export function summarizeReplace(report: ReplaceReport, pendingReview = 0): ReplaceSummaryCounts {
  const all = report.reconcile;
  const count = (pick: (r: ReplaceReport['reconcile'][number]) => unknown[]) => all.reduce((n, r) => n + pick(r).length, 0);
  const upgraded = all.flatMap((r) => r.upgraded);
  const review: ReviewItem[] = [
    ...all.flatMap((r) => r.demoted.map((d) => ({ nodeId: d.nodeId, before: shown(d.before.text), after: shown(d.after.text) }))),
    ...upgraded
      .filter((u) => u.anchorStatus === 'suggested')
      .map((u) => (u.before && u.after ? { nodeId: u.nodeId, before: shown(u.before.text), after: shown(u.after.text) } : { nodeId: u.nodeId })),
  ];
  const stale = count((r) => r.stale);
  const rematched = count((r) => r.rematched);
  const anchored = report.anchoring.anchored.length;
  return {
    kept: count((r) => r.kept),
    upgradedConfirmed: upgraded.filter((u) => u.anchorStatus === 'confirmed').length,
    stale,
    rematched,
    anchored,
    review,
    needsReview: review.length + stale + rematched + anchored > 0,
    pendingReview,
  };
}
