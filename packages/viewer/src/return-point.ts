// One-step "back to where you were" after a reader follows a peeked ref to its full item.
// Pure decisions only; capturing/restoring the scroll position is DOM work in App.tsx.

export type ReturnPoint = { mode: 'explore' | 'table'; designId: string | null; nodeId: string | null; paneScrollTop: number | null; windowScrollY: number };

export function recordReturn(current: ReturnPoint): ReturnPoint {
  return { mode: current.mode, designId: current.designId, nodeId: current.nodeId, paneScrollTop: current.paneScrollTop, windowScrollY: current.windowScrollY };
}

// The pill is for the item just opened; once the reader selects a different one, going "back"
// would be a surprise, so it goes away.
export function shouldClearReturn(point: ReturnPoint | null, selectedNodeId: string | null, followedNodeId: string): boolean {
  return point !== null && selectedNodeId !== followedNodeId;
}

// Where to scroll on Back. Both containers are restored: the chip may have lived in the table
// pane or at page level (logic panel, backlinks), and following it can move either one.
export function restorePlan(point: ReturnPoint): { pane: number | null; window: number } {
  return { pane: point.paneScrollTop, window: point.windowScrollY };
}
