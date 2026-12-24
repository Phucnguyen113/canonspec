import { badgeClass, nodeCode } from '../node-code';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { UiLocale, SpecBundle, SpecNode } from '@canonspec/shared';
import { toRectPercent } from '../scale';
import { tourIndex, tourStep } from '../tour';
import {
  connectorEndpoints,
  nestedHotspotOrigin,
  spotlightClipPath,
  spotlightOrigin,
  type ConnectorLine,
} from '../spotlight';
import { chromeFor } from '../i18n';
import { useStageInteraction } from '../use-stage-interaction';
import { badgeStyle, useBadgeLayout } from '../use-badge-layout';
import { BadgeLeaders } from '../badge-leaders';
import { IconDefault, IconFormat, IconLogic, IconMax, IconMin, IconRequired } from '../spec-icons';
import { HotspotTip } from '../hotspot-tip';
import { stageVars } from '../stage-vars';
import { useStageZoom } from '../use-stage-zoom';
import { ZoomControl } from '../zoom-control';
import { SpecText } from '../spec-text';
import { Backlinks } from '../backlinks';
import { CalloutState } from '../callout-state';
import { ItemSections, SECTIONS_AT_REST, SectionsContext } from '../item-sections';
import { CopyLinkButton } from '../copy-link-button';
import { ItemSourceLinks } from '../source-links';
import { SpotFocus, useFocusNode } from '../spot-focus';

// url(#id) resolves against the whole document, not the subtree, so two viewers mounted on
// one page would both point at whichever gradient was defined first -- and its vector is
// tied to that instance's line, so the second one would render with the wrong direction.
// A per-mount counter keeps them apart. Not Math.random: this also has to be stable enough
// to reason about, and a counter is.
let gradientSeq = 0;

export interface ExploreModeProps {
  bundle: SpecBundle;
  // A content language of the project's, from SpecBundle.languages -- not one of the app's own.
  lang: string;
  activeDesignId: string;
  activeNodeId: string | null;
  activeDesignCount: number;
  revealAll: boolean;
  onSelectNode: (nodeId: string | null) => void;
}

export function ExploreMode({
  bundle,
  lang,
  activeDesignId,
  activeNodeId,
  activeDesignCount,
  revealAll,
  onSelectNode,
}: ExploreModeProps) {
  const t = chromeFor(lang, bundle.chrome);
  const design = bundle.designs.find((d) => d.id === activeDesignId) ?? null;
  const nodes = useMemo(
    () => bundle.nodes.filter((n) => n.designId === activeDesignId).sort((a, b) => a.badge - b.badge),
    [bundle.nodes, activeDesignId],
  );
  const activeNode = useMemo(() => nodes.find((n) => n.id === activeNodeId) ?? null, [nodes, activeNodeId]);
  const {
    stageRef,
    hoverId,
    resetCycle,
    step,
    registerHotspot,
    handleClick,
    handleMouseMove,
    handleMouseLeave,
    handleHotspotKeyDown,
  } = useStageInteraction(nodes, onSelectNode, activeNodeId);

  const [line, setLine] = useState<ConnectorLine | null>(null);
  const [cardEl, setCardEl] = useState<HTMLDivElement | null>(null);
  // The spec card docks to the stage-wrap's right edge by default (see styles.ts) and stays
  // there across tour steps; `dragPos` is null until the reader drags it, after which it holds
  // a free wrap-relative position and the card switches to left/top anchoring. `dragging`
  // only drives the grabbing cursor and kills the card's transition while a drag is live.
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; baseLeft: number; baseTop: number } | null>(null);
  const gradientId = useMemo(() => `sv-callout-grad-${++gradientSeq}`, []);
  // Owns the stage measurement both the badge de-collision and the callout layout need --
  // one ResizeObserver on the stage, not two observing the same element.
  const { stageSize, badgeById, leaders, hueById } = useBadgeLayout(stageRef, nodes);

  // A second, DIFFERENT-element signal for the layout effect below: `origin` (the stage's
  // offset inside .sv-stage-wrap) is a function of .sv-stage-frame's box, not the stage's
  // own box, so it can change while `stageSize` above does not -- a design at 1:1, or a
  // width-only resize while the frame's height bound is binding, moves the frame without
  // moving the stage at all. This observes .sv-stage-frame, not .sv-stage a second time, so
  // it doesn't duplicate the ResizeObserver useBadgeLayout already owns; it fills in the one
  // signal that observer structurally cannot provide. Same "only commit a genuine change"
  // guard as use-badge-layout.ts, for the same reason: an unconditional setState on a fresh
  // object would re-run the layout effect on every sub-pixel reflow.
  const frameRef = useRef<HTMLDivElement>(null);
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const rect = frame.getBoundingClientRect();
      setFrameSize((prev) =>
        prev && Math.abs(prev.width - rect.width) < 0.5 && Math.abs(prev.height - rect.height) < 0.5
          ? prev
          : { width: rect.width, height: rect.height },
      );
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const zoom = useStageZoom(frameRef, stageRef);
  // The active node with its bbox grown to the focus minimum (spot-focus.tsx). Everything
  // that draws the spotlight takes this, never activeNode, so they agree on one rect.
  const { focusNode, stagePx, placement } = useFocusNode(stageRef, stageSize, activeNode, zoom.scale);

  // Switching design (via tabs) always starts the click-cycle clean -- ids never collide
  // across designs, but the invariant is simpler to reason about without stale index math
  // from a previous design's hit set carrying over. Also resets zoom/pan to fit, so a design
  // switch never inherits the previous design's view.
  useEffect(() => {
    resetCycle();
    zoom.fit();
    // A dragged-away panel belongs to the design it was dragged on; switching designs re-docks
    // it rather than leaving it parked over an unrelated screen.
    setDragPos(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDesignId]);

  // Measure-then-aim: the card's real size and position (its height depends on how much spec
  // text it holds, itself a function of `lang`; its position depends on where it is docked or
  // dragged to) is only known after this render commits, so the connector line is computed in
  // useLayoutEffect (before paint) from the card's measured rect -- see spotlight.ts's
  // connectorEndpoints doc comment. `dragPos` is in the deps so the line re-aims as the card
  // is dragged; each pointermove sets it and this recomputes the endpoints before the frame paints.
  useLayoutEffect(() => {
    if (!activeNode || !cardEl || !stageRef.current) {
      setLine(null);
      return;
    }
    const stageRect = stageRef.current.getBoundingClientRect();
    // getBoundingClientRect already reflects the zoom/pan transform, so connectorEndpoints'
    // inputs stay correct at any scale -- but ResizeObserver does not fire on a transform-only
    // change, so `zoom.transform` is in this effect's deps below to force a re-run, and when the
    // node has been panned fully out of the frame the line is hidden rather than pointing off-screen.
    const frameRect = frameRef.current?.getBoundingClientRect();
    if (frameRect) {
      // node's on-screen rect = its bbox fraction within the (transformed) stage rect
      const nx1 = stageRect.left + activeNode.bbox.x * stageRect.width;
      const ny1 = stageRect.top + activeNode.bbox.y * stageRect.height;
      const nx2 = nx1 + activeNode.bbox.w * stageRect.width;
      const ny2 = ny1 + activeNode.bbox.h * stageRect.height;
      const outside = nx2 < frameRect.left || nx1 > frameRect.right || ny2 < frameRect.top || ny1 > frameRect.bottom;
      if (outside) {
        setLine(null);
        return;
      }
    }
    // The callout SVG/card are positioned against .sv-stage-wrap, not .sv-stage (the card
    // must be able to overflow the design, which .sv-stage's own overflow:hidden forbids) --
    // but the stage no longer fills the wrap (see stage-vars.ts / styles.ts's three-bound
    // width rule), so connectorEndpoints' stage-relative math needs translating into
    // wrap-relative coordinates. .sv-stage's offsetParent IS .sv-stage-wrap (the intervening
    // .sv-stage-frame has no `position`, so it is transparent to the offsetParent walk), so
    // the delta between the two elements' rects is the stage's own position within the
    // element the callout actually renders inside -- getBoundingClientRect rather than
    // offsetLeft/offsetTop because the latter round to integer px, which could leave `origin`
    // up to 0.5px off the true sub-pixel offset. The card's own rect is translated into that
    // same wrap space so both endpoints of the line live in one coordinate system.
    //
    // This effect has to re-run whenever that delta can change, which is not only when the
    // stage itself resizes (`stageSize`): the delta is a function of the FRAME's box too, and
    // the frame can resize while the stage's own box stays put (a design rendering at 1:1, or
    // a width-only resize while the frame's height bound is binding) -- exactly the case
    // `frameSize` below exists to catch, or `origin` would go stale and the line would keep
    // pointing at the stage's old position.
    const wrapEl = stageRef.current.offsetParent as HTMLElement | null;
    const wrapRect = wrapEl?.getBoundingClientRect();
    const origin = wrapRect ? { x: stageRect.left - wrapRect.left, y: stageRect.top - wrapRect.top } : { x: 0, y: 0 };
    const cardRect = cardEl.getBoundingClientRect();
    const cardWrap = wrapRect
      ? { left: cardRect.left - wrapRect.left, top: cardRect.top - wrapRect.top, width: cardRect.width, height: cardRect.height }
      : { left: cardRect.left, top: cardRect.top, width: cardRect.width, height: cardRect.height };
    setLine(
      connectorEndpoints(focusNode ?? activeNode, { width: stageRect.width, height: stageRect.height }, cardWrap, origin),
    );
  }, [activeNode, focusNode, cardEl, lang, stageSize, stageRef, frameSize, zoom.transform, dragPos]);

  // Drag the panel by its header. Pointer capture keeps the move/up stream on the handle even
  // when the pointer outruns the card, and the position is clamped to the wrap so the panel
  // can never be dragged fully out of reach. Coordinates are wrap-relative to match the card's
  // absolute positioning context (.sv-stage-wrap, the card's offsetParent).
  const onHeadPointerDown = (e: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (!cardEl) return;
    const wrapRect = (cardEl.offsetParent as HTMLElement | null)?.getBoundingClientRect();
    const cardRect = cardEl.getBoundingClientRect();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      baseLeft: wrapRect ? cardRect.left - wrapRect.left : cardRect.left,
      baseTop: wrapRect ? cardRect.top - wrapRect.top : cardRect.top,
    };
    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onHeadPointerMove = (e: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || !cardEl) return;
    const wrapRect = (cardEl.offsetParent as HTMLElement | null)?.getBoundingClientRect();
    let left = d.baseLeft + (e.clientX - d.startX);
    let top = d.baseTop + (e.clientY - d.startY);
    if (wrapRect) {
      const maxLeft = wrapRect.width - cardEl.offsetWidth - 4;
      const maxTop = wrapRect.height - cardEl.offsetHeight - 4;
      left = Math.min(Math.max(left, 4), Math.max(4, maxLeft));
      top = Math.min(Math.max(top, 4), Math.max(4, maxTop));
    }
    setDragPos({ left, top });
  };
  const onHeadPointerUp = (e: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  if (!design) return null;
  const spec = activeNode ? bundle.specs[activeNode.id] : undefined;
  const section = activeNode?.sectionId ? bundle.sections.find((s) => s.id === activeNode.sectionId) : undefined;

  return (
    <div className={`sv-stage-wrap${activeNode ? ' spotlight' : ''}${revealAll ? ' reveal-all' : ''}${
        hoverId ? ' has-hover' : ''
      }`}>
      <div
        className={`sv-stage-frame${zoom.isPanning ? ' panning' : ''}`}
        ref={frameRef}
        onMouseDown={zoom.onFrameMouseDown}
        onMouseEnter={() => (zoom.hovering.current = true)}
        onMouseLeave={() => (zoom.hovering.current = false)}
      >
        <div
          ref={stageRef}
          className="sv-stage"
          style={{ ...stageVars(design), ...zoom.contentStyle }}
          onClick={(e) => {
            if (zoom.suppressNextClick()) return;
            handleClick(e);
          }}
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
        >
          <img className="sv-bg-blur" src={design.imageUrl} alt="" />
          <img
            className="sv-bg-sharp"
            src={design.imageUrl}
            alt={design.label}
            style={{ clipPath: spotlightClipPath(focusNode, stagePx && { stagePx, zoom: zoom.scale, placement }), transformOrigin: spotlightOrigin(focusNode) }}
          />
          <SpotFocus node={focusNode} placement={placement} hue={focusNode ? hueById.get(focusNode.id) : undefined} lang={lang} />
          <BadgeLeaders placements={leaders} stageSize={stageSize} highlightId={hoverId ?? activeNodeId} hueById={hueById} />
          {nodes.map((n) => {
            const nestedOrigin = nestedHotspotOrigin(n, focusNode);
            return (
              <button
                key={n.id}
                data-sv-item={n.id}
                type="button"
                ref={(el) => registerHotspot(n.id, el as HTMLButtonElement | null)}
                className={`sv-hotspot sv-hue-${hueById.get(n.id) ?? 0}${n.id === hoverId || n.id === activeNodeId ? ' hover' : ''}${
                  nestedOrigin ? ' nested' : ''
                }`}
                style={{ ...toRectPercent(n.bbox), transformOrigin: nestedOrigin ?? undefined }}
                aria-label={`${nodeCode(n)}. ${n.name[lang]}`}
                aria-pressed={n.id === activeNodeId}
                onKeyDown={(e) => handleHotspotKeyDown(e, n)}
              >
                <span className={badgeClass(n)} data-sv-chip={n.id} style={badgeStyle(badgeById.get(n.id), zoom.scale)}>
                  {nodeCode(n)}
                </span>
              </button>
            );
          })}
          <HotspotTip nodes={nodes} hoverId={hoverId} activeNodeId={activeNodeId} hueById={hueById} lang={lang} />
        </div>
        <ZoomControl
          scale={zoom.scale}
          onZoomIn={() => zoom.zoomBy(1.25)}
          onZoomOut={() => zoom.zoomBy(1 / 1.25)}
          onFit={zoom.fit}
          labels={{ zoomIn: t.zoomIn, zoomOut: t.zoomOut, fit: t.zoomFit }}
        />
      </div>

      {/* No viewBox: the SVG is stretched over the stage-wrap, so one user unit is one CSS
          pixel -- the same space calloutLayout's `origin` param translates its coordinates
          into (see spotlight.ts), so they go straight in from there. The two endpoints mark
          where the line leaves the node and where it meets the card, which is what makes a
          long line traceable rather than something to squint along. */}
      <svg className="sv-callout-svg">
        <defs>
          {/* userSpaceOnUse with the line's own endpoints, NOT the default
              objectBoundingBox: this line is usually almost perfectly horizontal, so its
              bounding box is near-zero-height and a bounding-box gradient would be
              degenerate. Tying the gradient vector to the same coordinates the line uses
              makes it run along the line at any angle, and re-aim itself when the card
              moves to the other side of the stage. */}
          <linearGradient
            id={gradientId}
            gradientUnits="userSpaceOnUse"
            x1={line?.lineX1 ?? 0}
            y1={line?.lineY1 ?? 0}
            x2={line?.lineX2 ?? 0}
            y2={line?.lineY2 ?? 0}
          >
            <stop offset="0%" stop-color="var(--sv-callout-from)" />
            <stop offset="100%" stop-color="var(--sv-callout-to)" />
          </linearGradient>
        </defs>
        <line
          stroke={`url(#${gradientId})`}
          x1={line?.lineX1 ?? 0}
          y1={line?.lineY1 ?? 0}
          x2={line?.lineX2 ?? 0}
          y2={line?.lineY2 ?? 0}
        />
        <circle className="sv-callout-anchor" cx={line?.lineX1 ?? 0} cy={line?.lineY1 ?? 0} r={3.5} />
        <circle className="sv-callout-cap" cx={line?.lineX2 ?? 0} cy={line?.lineY2 ?? 0} r={3} />
      </svg>
      {activeNode && (
        <div
          ref={setCardEl}
          className={`sv-callout-card${dragPos ? ' floating' : ''}${dragging ? ' dragging' : ''}`}
          style={dragPos ? { left: `${dragPos.left}px`, top: `${dragPos.top}px` } : undefined}
        >
          <div
            className="sv-callout-head"
            onPointerDown={onHeadPointerDown}
            onPointerMove={onHeadPointerMove}
            onPointerUp={onHeadPointerUp}
          >
            <h2>
              <span className={`sv-num sv-hue-${hueById.get(activeNode.id) ?? 0}`}>{nodeCode(activeNode)}</span>
              {activeNode.name[lang]}
            </h2>
            <div className="sv-meta">
              {activeNode.itemType}
              {section ? ` · ${section.name[lang]}` : ''}
            </div>
            <CopyLinkButton nodeId={activeNode.id} />
            <ItemSourceLinks nodeId={activeNode.id} />
            <span className="sv-drag-grip" aria-hidden="true">
              ⠿
            </span>
          </div>
          <div className="sv-callout-body">
            <CalloutState nodeId={activeNode.id} />
            {spec ? (
              <>
                <SpecField
                  icon={<IconRequired />}
                  label={t.requiredLabel}
                  value={spec.required ? t.requiredYes : t.requiredNo}
                />
                {spec.min && <SpecField icon={<IconMin />} label={t.minLabel} value={spec.min} />}
                {spec.max && <SpecField icon={<IconMax />} label={t.maxLabel} value={spec.max} />}
                {spec.default && <SpecField icon={<IconDefault />} label={t.defaultLabel} value={spec.default} />}
                {spec.formatPlaceholder && (
                  <SpecField icon={<IconFormat />} label={t.formatPlaceholderLabel} value={spec.formatPlaceholder} />
                )}
                {spec.logic[lang] && (
                  <SpecField icon={<IconLogic />} label={t.logicLabel} value={<SpecText text={spec.logic[lang]} />} />
                )}
              </>
            ) : (
              <p className="sv-empty">{t.emptySpec}</p>
            )}
            {/* `Mở hết` and the filter are Table's. */}
            <SectionsContext.Provider value={SECTIONS_AT_REST}>
              <ItemSections nodeId={activeNode.id} lang={lang} t={t} />
            </SectionsContext.Provider>
            <Backlinks refKey={`node:${activeNode.id}`} withoutRules />
          </div>
          <TourFooter nodes={nodes} activeNodeId={activeNodeId} lang={lang} chrome={bundle.chrome} onStep={step} />
        </div>
      )}
      {/* The count leads the hint because this line is the only place it appears when the
          screen has a single design -- App renders no design tabs at all in that case. */}
      <p className="sv-hint">
        <strong className="sv-hint-count">{t.thisDesignCount(activeDesignCount)}</strong> · {t.clickHint}
      </p>
    </div>
  );
}

/**
 * Where the reader is in this design's items, and how to move. Explore mode only: Table
 * mode's row list already IS the item list, so a second navigation control there would
 * compete with it. Both modes still step with the arrow keys.
 *
 * Each button's disabled state comes from the same `tourStep` call that would perform the
 * move, so a button can never look available while doing nothing (or the reverse).
 */
function TourFooter({
  nodes,
  activeNodeId,
  lang,
  chrome,
  onStep,
}: {
  nodes: SpecNode[];
  activeNodeId: string | null;
  lang: string;
  chrome: UiLocale;
  onStep: (dir: 1 | -1) => boolean;
}) {
  const t = chromeFor(lang, chrome);
  const index = tourIndex(nodes, activeNodeId);
  if (index === -1) return null;
  const position = index + 1;
  return (
    <div className="sv-tour">
      <div className="sv-tour-status">
        <span className="sv-tour-count">{t.tourPosition(position, nodes.length)}</span>
        <span className="sv-tour-bar" aria-hidden="true">
          <span style={{ width: `${(position / nodes.length) * 100}%` }} />
        </span>
      </div>
      <div className="sv-tour-nav">
        <button
          type="button"
          className="sv-tour-btn"
          disabled={tourStep(nodes, activeNodeId, -1) === null}
          onClick={() => onStep(-1)}
        >
          <span aria-hidden="true">←</span> {t.tourPrev}
        </button>
        <button
          type="button"
          className="sv-tour-btn primary"
          disabled={tourStep(nodes, activeNodeId, 1) === null}
          onClick={() => onStep(1)}
        >
          {t.tourNext} <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  );
}

// The icon is decoration beside a label that already names the field, so it is aria-hidden
// (in spec-icons.tsx) and never the only carrier of meaning.
function SpecField({ icon, label, value }: { icon: JSX.Element; label: string; value: string | JSX.Element }) {
  return (
    <div className="sv-field">
      {icon}
      <div className="sv-field-body">
        <label>{label}</label>
        <div className="sv-val">{value}</div>
      </div>
    </div>
  );
}
