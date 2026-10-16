// One-step "back to where you were" after a reader follows a peeked ref to its full item.
// Pure decisions only; capturing/restoring the scroll position is DOM work in App.tsx.

export type ReturnPoint = { mode: 'explore' | 'table'; designId: string | null; nodeId: string | null; scrollTop: number };

export function recordReturn(current: ReturnPoint): ReturnPoint {
  return { mode: current.mode, designId: current.designId, nodeId: current.nodeId, scrollTop: current.scrollTop };
}

// The pill is for the item just opened; once the reader selects a different one, going "back"
// would be a surprise, so it goes away.
export function shouldClearReturn(point: ReturnPoint | null, selectedNodeId: string | null, followedNodeId: string): boolean {
  return point !== null && selectedNodeId !== followedNodeId;
}
