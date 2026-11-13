// The audit line for a refused HTML design upload (spec §4: fail-closed, "log one JSON line").
// createDesignsFromHtml does not know who asked or through which door, so the web routes and the
// MCP tool call this when they turn a refusal into an error for the user.
import 'server-only';

export interface HtmlRejection {
  userId: string;
  projectId: string;
  /** null when the target was a screen still to be created. */
  screenId: string | null;
  via: 'web' | 'mcp';
  reasons: string[];
}

const REASONS_MAX = 50;
const REASON_MAX = 500;

export function logHtmlRejection(e: HtmlRejection): void {
  const line = {
    at: new Date().toISOString(),
    userId: e.userId,
    projectId: e.projectId,
    screenId: e.screenId,
    via: e.via,
    reasons: e.reasons.slice(0, REASONS_MAX).map((reason) => reason.slice(0, REASON_MAX)),
  };
  console.warn('[html-design] rejected', JSON.stringify(line));
}
