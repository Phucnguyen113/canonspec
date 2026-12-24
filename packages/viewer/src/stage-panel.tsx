import { useEffect, useMemo, useRef } from 'preact/hooks';
import type { SpecBundle } from '@canonspec/shared';
import { badgeClass, nodeCode } from './node-code';
import { toRectPercent } from './scale';
import { nestedHotspotOrigin, spotlightClipPath, spotlightOrigin } from './spotlight';
import { chromeFor } from './i18n';
import { useStageInteraction } from './use-stage-interaction';
import { badgeStyle, useBadgeLayout } from './use-badge-layout';
import { BadgeLeaders } from './badge-leaders';
import { HotspotTip } from './hotspot-tip';
import { stageVars } from './stage-vars';
import { useStageZoom } from './use-stage-zoom';
import { ZoomControl } from './zoom-control';
import { SpotFocus, useFocusNode } from './spot-focus';

export interface StagePanelProps {
  bundle: SpecBundle;
  // A content language of the project's, from SpecBundle.languages -- not one of the app's own.
  lang: string;
  activeDesignId: string;
  activeNodeId: string | null;
  revealAll: boolean;
  // Carries designId up to App, which owns activeDesignId: the list beside the stage (Table's
  // rows or cards) can select a node on a design other than the one shown.
  onSelectNode: (designId: string, nodeId: string | null) => void;
  // Filled with the stage's click-cycle reset. A pick from the list beside the stage is an
  // explicit, unrelated choice and must not leave a cycle primed from an earlier click on an
  // overlapping spot (see table.tsx's selectRow).
  resetCycleRef?: { current: (() => void) | null };
  // The id of a selection that must not move keyboard focus to its hotspot (the cards'
  // scroll-follow): see useStageInteraction.
  quietIdRef?: { current: string | null };
}

// The design image beside a list: spotlight, zoom, hotspots and badge leaders. Shared by Table
// with and without cards, which differ only in what sits next to it. Explore mode keeps its own stage
// because its callout card is part of the stage.
export function StagePanel({ bundle, lang, activeDesignId, activeNodeId, revealAll, onSelectNode, resetCycleRef, quietIdRef }: StagePanelProps) {
  const t = chromeFor(lang, bundle.chrome);
  const design = bundle.designs.find((d) => d.id === activeDesignId) ?? null;
  const stageNodes = useMemo(
    () => bundle.nodes.filter((n) => n.designId === activeDesignId).sort((a, b) => a.badge - b.badge),
    [bundle.nodes, activeDesignId],
  );
  const activeNode = useMemo(() => stageNodes.find((n) => n.id === activeNodeId) ?? null, [stageNodes, activeNodeId]);

  const {
    stageRef,
    hoverId,
    resetCycle,
    registerHotspot,
    handleClick,
    handleMouseMove,
    handleMouseLeave,
    handleHotspotKeyDown,
  } = useStageInteraction(stageNodes, (nodeId) => onSelectNode(activeDesignId, nodeId), activeNodeId, quietIdRef);
  if (resetCycleRef) resetCycleRef.current = resetCycle;
  const { stageSize, badgeById, leaders, hueById } = useBadgeLayout(stageRef, stageNodes);

  const frameRef = useRef<HTMLDivElement>(null);
  const zoom = useStageZoom(frameRef, stageRef);
  // See explore.tsx: every spotlight consumer takes the focus node, never activeNode.
  const { focusNode, stagePx, placement } = useFocusNode(stageRef, stageSize, activeNode, zoom.scale);

  // Switching the stage's active design -- via a design tab or a list pick for a node on a
  // different design -- always starts the click-cycle clean and resets zoom/pan to fit, same
  // as Explore mode: see explore.tsx's identical effect for why.
  useEffect(() => {
    resetCycle();
    zoom.fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDesignId]);

  if (!design) return null;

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
          {stageNodes.map((n) => {
            const nestedOrigin = nestedHotspotOrigin(n, focusNode);
            return (
              <button
                key={n.id}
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
          <HotspotTip nodes={stageNodes} hoverId={hoverId} activeNodeId={activeNodeId} hueById={hueById} lang={lang} />
        </div>
        <ZoomControl
          scale={zoom.scale}
          onZoomIn={() => zoom.zoomBy(1.25)}
          onZoomOut={() => zoom.zoomBy(1 / 1.25)}
          onFit={zoom.fit}
          labels={{ zoomIn: t.zoomIn, zoomOut: t.zoomOut, fit: t.zoomFit }}
        />
      </div>
    </div>
  );
}
