import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { centerTransform, clampPan, zoomAt, type Point, type Size, type Transform } from '@screen-spec/shared';

const ZOOM_STEP = 1.25;

function sizeOf(el: HTMLElement | null): Size | null {
  if (!el) return null;
  return { width: el.clientWidth, height: el.clientHeight };
}

export interface StageZoom {
  transform: Transform;
  contentStyle: { transform: string; transformOrigin: string; ['--sv-zoom']: string };
  scale: number;
  isPanning: boolean;
  zoomBy(factor: number): void;
  fit(): void;
  onFrameMouseDown(e: MouseEvent): void;
  suppressNextClick(): boolean;
  hovering: RefObject<boolean>;
}

export function useStageZoom(frameRef: RefObject<HTMLElement>, stageRef: RefObject<HTMLElement>): StageZoom {
  const [transform, setTransform] = useState<Transform>({ scale: 1, tx: 0, ty: 0 });
  const [isPanning, setIsPanning] = useState(false);
  // The stage stays flex-centred in normal flow, so its layout box is transform-independent;
  // clientWidth/clientHeight give the unscaled content/viewport sizes clampPan needs.
  const sizesRef = useRef<{ content: Size; viewport: Size } | null>(null);
  const atRestRef = useRef(true); // still at centre → keep re-centring on resize instead of clamping
  const panRef = useRef<{ startX: number; startY: number; startTx: number; startTy: number } | null>(null);
  const didPanRef = useRef(false);
  const spaceRef = useRef(false);
  const hovering = useRef(false);

  const measure = useCallback((): { content: Size; viewport: Size } | null => {
    const content = sizeOf(stageRef.current);
    const viewport = sizeOf(frameRef.current);
    if (!content || !viewport) return null;
    const sizes = { content, viewport };
    sizesRef.current = sizes;
    return sizes;
  }, [frameRef, stageRef]);

  // Keep the rest state centred as the frame/stage resize (breakpoints, tab switches). Once the
  // user has zoomed/panned, re-clamp instead of re-centring so their view is preserved.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const frame = frameRef.current;
    const stage = stageRef.current;
    if (!frame || !stage) return;
    const observer = new ResizeObserver(() => {
      const sizes = measure();
      if (!sizes) return;
      setTransform((t) =>
        atRestRef.current ? centerTransform(sizes.content, sizes.viewport) : clampPan(t, sizes.content, sizes.viewport),
      );
    });
    observer.observe(frame);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [frameRef, stageRef, measure]);

  // Ctrl/Cmd+wheel (and trackpad pinch, a ctrlKey wheel) zooms to the cursor. Plain wheel is left
  // alone so the page and the Table spec sheet scroll natively. Manual non-passive listener
  // because Preact does not guarantee onWheel is non-passive and preventDefault must land.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    function onWheel(e: WheelEvent) {
      if (!(e.ctrlKey || e.metaKey)) return; // plain wheel → native scroll
      const sizes = sizesRef.current ?? measure();
      if (!sizes) return;
      e.preventDefault();
      const rect = frame!.getBoundingClientRect();
      const cursor: Point = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      atRestRef.current = false;
      setTransform((t) => clampPan(zoomAt(t, cursor, Math.exp(-e.deltaY * 0.01)), sizes.content, sizes.viewport));
    }
    frame.addEventListener('wheel', onWheel, { passive: false });
    return () => frame.removeEventListener('wheel', onWheel);
  }, [frameRef, measure]);

  // Pan drag: middle-button always, left-button only while Space is held. Window-level move/up.
  useEffect(() => {
    if (!isPanning) return;
    function onMove(e: MouseEvent) {
      const state = panRef.current;
      const sizes = sizesRef.current;
      if (!state || !sizes) return;
      const dx = e.clientX - state.startX;
      const dy = e.clientY - state.startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) didPanRef.current = true;
      setTransform((t) =>
        clampPan({ ...t, tx: state.startTx + dx, ty: state.startTy + dy }, sizes.content, sizes.viewport),
      );
    }
    function onUp() {
      setIsPanning(false);
      panRef.current = null;
      // Defer clearing so the synthetic click this gesture may fire still sees didPan === true.
      setTimeout(() => {
        didPanRef.current = false;
      }, 0);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [isPanning]);

  // Space-to-pan, scoped to when the pointer is over this viewer (multiple viewers can share a
  // page; a global Space must not arm every one, nor hijack Space while typing in a field).
  useEffect(() => {
    function isTypingTarget(t: EventTarget | null): boolean {
      const el = t as HTMLElement | null;
      return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.code !== 'Space' || !hovering.current || isTypingTarget(e.target)) return;
      e.preventDefault();
      spaceRef.current = true;
    }
    function onKeyUp(e: KeyboardEvent) {
      if (e.code === 'Space') spaceRef.current = false;
    }
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  const onFrameMouseDown = useCallback((e: MouseEvent) => {
    const middle = e.button === 1;
    const spaceLeft = e.button === 0 && spaceRef.current;
    if (!middle && !spaceLeft) return;
    e.preventDefault();
    measure();
    setTransform((t) => {
      panRef.current = { startX: e.clientX, startY: e.clientY, startTx: t.tx, startTy: t.ty };
      return t;
    });
    atRestRef.current = false;
    setIsPanning(true);
  }, [measure]);

  const zoomBy = useCallback((factor: number) => {
    const sizes = sizesRef.current ?? measure();
    if (!sizes) return;
    const center: Point = { x: sizes.viewport.width / 2, y: sizes.viewport.height / 2 };
    atRestRef.current = false;
    setTransform((t) => clampPan(zoomAt(t, center, factor), sizes.content, sizes.viewport));
  }, [measure]);

  const fit = useCallback(() => {
    const sizes = measure();
    if (!sizes) return;
    atRestRef.current = true;
    setTransform(centerTransform(sizes.content, sizes.viewport));
  }, [measure]);

  const suppressNextClick = useCallback(() => didPanRef.current || spaceRef.current, []);

  // Rendered delta = absolute transform minus the flex-centred rest position, so an in-flow,
  // flex-centred stage renders at the right screen position while state stays in the absolute
  // space clampPan/zoomAt expect. At rest the delta is (0,0) → identical to today.
  const rest = sizesRef.current ? centerTransform(sizesRef.current.content, sizesRef.current.viewport) : { tx: 0, ty: 0 };
  const contentStyle = {
    transform: `translate(${transform.tx - rest.tx}px, ${transform.ty - rest.ty}px) scale(${transform.scale})`,
    transformOrigin: '0 0',
    ['--sv-zoom']: String(transform.scale),
  };

  return {
    transform,
    contentStyle,
    scale: transform.scale,
    isPanning,
    zoomBy,
    fit,
    onFrameMouseDown,
    suppressNextClick,
    hovering,
  };
}

export { ZOOM_STEP };
