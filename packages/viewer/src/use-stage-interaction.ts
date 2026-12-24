import { useEffect, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { SpecNode } from '@canonspec/shared';
import { hitTest, resolveHit, type CycleState } from './hit-test';
import { tourStep } from './tour';

type Point = { x: number; y: number };

/** The node a badge chip belongs to, when the event started on one (see `data-sv-chip`). */
function chipNodeId(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  return target.closest<HTMLElement>('[data-sv-chip]')?.dataset.svChip ?? null;
}

function bboxCenter(node: SpecNode): Point {
  return { x: node.bbox.x + node.bbox.w / 2, y: node.bbox.y + node.bbox.h / 2 };
}

const ACTIVATE_KEYS = new Set(['Enter', ' ']);
// Arrows walk the tour instead of re-activating the focused node. They are handled HERE, on
// the focused hotspot, and never on `document`: a document-level listener would swallow
// arrow-key page scrolling for the whole host page for as long as a spotlight is open.
const STEP_KEYS: Record<string, 1 | -1> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
};

// Shared between Explore and Table mode's stage -- both hit-test the same way against
// whichever node list they're given, and hit-test.ts's cycle-on-repeat-click behavior needs
// to stay identical in both places. One implementation, not two that can drift.
export function useStageInteraction(
  nodes: SpecNode[],
  onSelectNode: (nodeId: string | null) => void,
  activeNodeId: string | null,
  // A selection made by scrolling the list beside the stage (Table's cards): the stage shows it but
  // must not take keyboard focus, or the reader's next arrow key would walk the tour instead of
  // scrolling the cards.
  quietIdRef?: { current: string | null },
) {
  const stageRef = useRef<HTMLDivElement>(null);
  const cycleRef = useRef<CycleState | undefined>(undefined);
  // The rendered hotspot button per node id, so focus can be moved to the SELECTED node.
  // Needed because a click is resolved by hitTest on the stage div, not by which button the
  // browser happened to focus -- with overlapping nodes those are routinely different, and
  // Safari/macOS does not focus buttons on click at all. Without this the arrow keys would
  // work only intermittently.
  const hotspotsRef = useRef(new Map<string, HTMLButtonElement>());
  const [hoverId, setHoverId] = useState<string | null>(null);

  function activateAtPoint(point: Point) {
    const hits = hitTest(nodes, point);
    const { node, cycle } = resolveHit(hits, cycleRef.current);
    cycleRef.current = cycle;
    onSelectNode(node ? node.id : null);
  }

  function pointerPct(e: JSX.TargetedMouseEvent<HTMLDivElement>): Point {
    const rect = stageRef.current!.getBoundingClientRect();
    return { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height };
  }

  function resetCycle() {
    cycleRef.current = undefined;
  }

  function handleClick(e: JSX.TargetedMouseEvent<HTMLDivElement>) {
    const chipId = chipNodeId(e.target);
    if (chipId) {
      // A chip is an explicit pick of ITS node, not a point to hit-test: it sits on its bbox
      // corner, which in a tight stack is also inside the neighbouring box -- hit-testing
      // there would select the row the reader did not click the number of.
      resetCycle();
      onSelectNode(chipId);
      return;
    }
    activateAtPoint(pointerPct(e));
  }

  function handleMouseMove(e: JSX.TargetedMouseEvent<HTMLDivElement>) {
    // Same reason as handleClick: pointing at #25 must light up box 25, not whichever box
    // happens to lie under the chip.
    const chipId = chipNodeId(e.target);
    if (chipId) {
      setHoverId(chipId);
      return;
    }
    const hits = hitTest(nodes, pointerPct(e));
    setHoverId(hits[0]?.id ?? null);
  }

  function handleMouseLeave() {
    setHoverId(null);
  }

  /**
   * Move one step along the tour. Returns false when the step was refused (already at that
   * end), so key handling can leave the event alone and let the page scroll normally.
   *
   * Selecting through any path other than a stage click must reset the click-cycle -- see
   * table.tsx's selectRow, where leaving it primed made a later click on an overlapping spot
   * resume mid-cycle instead of starting at the topmost-smallest node.
   */
  function step(dir: 1 | -1): boolean {
    const nextId = tourStep(nodes, activeNodeId, dir);
    if (!nextId) return false;
    resetCycle();
    onSelectNode(nextId);
    return true;
  }

  function handleHotspotKeyDown(e: JSX.TargetedKeyboardEvent<HTMLButtonElement>, node: SpecNode) {
    const dir = STEP_KEYS[e.key];
    if (dir) {
      if (step(dir)) e.preventDefault();
      return;
    }
    if (!ACTIVATE_KEYS.has(e.key)) return;
    e.preventDefault();
    activateAtPoint(bboxCenter(node));
  }

  /** Ref callback for a hotspot button, so the hook can focus the selected node's element. */
  function registerHotspot(nodeId: string, el: HTMLButtonElement | null) {
    if (el) hotspotsRef.current.set(nodeId, el);
    else hotspotsRef.current.delete(nodeId);
  }

  // Focus follows selection. Beyond making the arrow keys reliable, this is simply correct:
  // the thing the reader just selected is the thing their keyboard should be pointed at.
  // preventScroll matters because the stage can sit off-screen in Table mode's sticky
  // layout, and yanking the page to it on every row click would be its own bug.
  useEffect(() => {
    if (!activeNodeId || quietIdRef?.current === activeNodeId) return;
    hotspotsRef.current.get(activeNodeId)?.focus({ preventScroll: true });
  }, [activeNodeId]);

  // Escape always closes/deactivates regardless of which element currently has focus.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        resetCycle();
        onSelectNode(null);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onSelectNode]);

  return {
    stageRef,
    hoverId,
    resetCycle,
    step,
    registerHotspot,
    handleClick,
    handleMouseMove,
    handleMouseLeave,
    handleHotspotKeyDown,
  };
}
