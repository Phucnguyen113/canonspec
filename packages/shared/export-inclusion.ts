// The one rule for "does this spec item reach the file a customer downloads"
// (2026-09-23-eval-remediation, phase 1). It used to be spelled out twice -- build-bundle.ts and
// build-project-zip.ts's preflight -- and the two drifted once already. Pure and DB-free: callers
// map their Prisma rows into ExportInclusionInput.
//
// This phase does NOT change the rule; it only names it and reports its consequences. Whether a
// draft design item should keep shipping is decision D1 (plan.md, phase 2).

// Business-logic (screen-scoped) items' publish gate, as an allowlist: a status value this set
// has not been taught keeps the gate closed.
export const PUBLISHED_STATUSES: ReadonlySet<string> = new Set(['review', 'approved']);

export interface ExportInclusionInput {
  include: boolean;
  specScope: string;
  anchorStatus: string;
  status: string;
  hasBbox: boolean;
  hasDesign: boolean;
  hasSpec: boolean;
}

// Defensive, not decorative: the write paths already refuse to anchor a screen-scoped item, but
// this is the filter that produces a file a customer downloads and nobody can correct
// afterwards. A clause here makes "no business-logic item ever appears as a hotspot"
// structurally true rather than true-because-the-write-side-is-correct.
export function isExportedNodeItem(n: ExportInclusionInput): boolean {
  return n.include && n.specScope === 'node' && n.anchorStatus === 'confirmed' && n.hasBbox && n.hasDesign;
}

export function isExportedLogicItem(n: ExportInclusionInput): boolean {
  return n.include && n.specScope === 'screen' && PUBLISHED_STATUSES.has(n.status) && n.hasSpec;
}

export function isExportedItem(n: ExportInclusionInput): boolean {
  return isExportedNodeItem(n) || isExportedLogicItem(n);
}

export interface ExportCoverageInput extends ExportInclusionInput {
  // Written in the project's primary language (completeness.ts isWrittenIn).
  written: boolean;
  // Anchor confirmed by an agent that no person has checked yet (Node.anchorConfirmedVia).
  agentConfirmed: boolean;
}

export interface ExportCoverage {
  exported: number;
  // Content an author finished that the customer will NOT see -- node-scoped (design) items
  // only. A written design item is excluded for a *position* reason (not anchored/no bbox/no
  // design), which is a different fix than a written business rule held back by its own
  // status -- see excludedDraftLogic, which is the screen-scoped counterpart.
  excludedWritten: number;
  // Exported items the customer WILL see with no content in the primary language.
  exportedUnwritten: number;
  // Design items still marked draft that the customer WILL see.
  exportedDraft: number;
  // Written screen-scoped (business-logic) items held back only because they are still
  // `draft` -- given `written` implies a Spec row with primary-language content, `draft` status
  // is the only thing isExportedLogicItem can still be refusing on. Counted apart from
  // excludedWritten so the export page can name the actual, actionable reason ("still Draft")
  // instead of the position-shaped message that never applies to a screen-scoped item.
  excludedDraftLogic: number;
  // Exported items whose anchor an agent confirmed and no person has checked. A person's
  // approval in the app converts the marker to 'human', so a screen a person approved
  // contributes none; an agent's approval (approve_screen, local mode) leaves the marker as it
  // is, so that screen's agent-confirmed anchors still count here.
  exportedAgentConfirmed: number;
}

export function summarizeExportCoverage(items: ExportCoverageInput[]): ExportCoverage {
  const coverage: ExportCoverage = {
    exported: 0,
    excludedWritten: 0,
    exportedUnwritten: 0,
    exportedDraft: 0,
    excludedDraftLogic: 0,
    exportedAgentConfirmed: 0,
  };
  for (const it of items) {
    if (!it.include) continue;
    const exported = isExportedItem(it);
    if (exported) coverage.exported++;
    if (!exported && it.written) {
      if (it.specScope === 'node') coverage.excludedWritten++;
      else if (it.specScope === 'screen') coverage.excludedDraftLogic++;
    }
    if (exported && !it.written) coverage.exportedUnwritten++;
    if (exported && it.agentConfirmed) coverage.exportedAgentConfirmed++;
    if (isExportedNodeItem(it) && it.status === 'draft') coverage.exportedDraft++;
  }
  return coverage;
}

/** Who vouched for a confirmed anchor. Null on the row whenever it is not confirmed. */
export const ANCHOR_CONFIRMED_VIA = ['human', 'agent'] as const;
export type AnchorConfirmedVia = (typeof ANCHOR_CONFIRMED_VIA)[number];
