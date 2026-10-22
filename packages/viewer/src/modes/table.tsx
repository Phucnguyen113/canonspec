import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { UiLocale, SpecBundle, SpecNode } from '@screen-spec/shared';
import { toRectPercent } from '../scale';
import { nestedHotspotOrigin, spotlightClipPath, spotlightOrigin } from '../spotlight';
import { chromeFor } from '../i18n';
import { buildConstraintChips } from '../constraint-chips';
import { useStageInteraction } from '../use-stage-interaction';
import { badgeStyle, useBadgeLayout } from '../use-badge-layout';
import { BadgeLeaders } from '../badge-leaders';
import { HotspotTip } from '../hotspot-tip';
import { stageVars } from '../stage-vars';
import { useStageZoom } from '../use-stage-zoom';
import { ZoomControl } from '../zoom-control';
import { SpecText } from '../spec-text';
import { CopyLinkButton } from '../copy-link-button';
import { RuleStrip, useVisibleRows } from '../rule-strip-view';
import { refChipLabel, refTargetOf } from '../refs';
import { SpotFocus, useFocusNode } from '../spot-focus';

export interface TableModeProps {
  bundle: SpecBundle;
  // A content language of the project's, from SpecBundle.languages -- not one of the app's own.
  lang: string;
  activeDesignId: string;
  activeNodeId: string | null;
  activeDesignCount: number;
  screenTotalCount: number;
  // Business-logic items are NOT part of screenTotalCount -- they are in their own panel and
  // on no design. Passed so the summary can say so instead of quietly under-reporting.
  logicCount: number;
  revealAll: boolean;
  // Unlike Explore mode, a row can belong to a design other than the one currently shown
  // in the stage panel -- selecting it must switch the stage's active design too, so this
  // carries designId (not just nodeId) up to App, which owns activeDesignId.
  onSelectNode: (designId: string, nodeId: string | null) => void;
}

// Table mode is the full spec sheet for the WHOLE screen (every design), grouped by
// Section -- Section is screen-wide, not per-design (see schema.prisma's Section model),
// and badges are already unique per screen, so filtering the table to one design's tab
// would fragment any section whose rows span more than one design. The stage panel still
// only shows one design's image at a time (an image can't show two designs at once); a row
// belonging to a different design switches the stage's active tab when clicked.
export function TableMode({
  bundle,
  lang,
  activeDesignId,
  activeNodeId,
  activeDesignCount,
  screenTotalCount,
  logicCount,
  revealAll,
  onSelectNode,
}: TableModeProps) {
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
  } = useStageInteraction(stageNodes, (nodeId) => onSelectNode(activeDesignId, nodeId), activeNodeId);
  const { stageSize, badgeById, leaders, hueById } = useBadgeLayout(stageRef, stageNodes);

  const frameRef = useRef<HTMLDivElement>(null);
  const zoom = useStageZoom(frameRef, stageRef);
  // See explore.tsx: every spotlight consumer takes the focus node, never activeNode.
  const { focusNode, stagePx, placement } = useFocusNode(stageRef, stageSize, activeNode, zoom.scale);

  // Switching the stage's active design -- via a design tab or a row click for a node on a
  // different design -- always starts the click-cycle clean and resets zoom/pan to fit, same
  // as Explore mode: see explore.tsx's identical effect for why.
  useEffect(() => {
    resetCycle();
    zoom.fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeDesignId]);

  // A row selection is an explicit, unrelated pick -- it must not leave a stage click-cycle
  // primed from an earlier, unrelated overlapping-node click on this same design. Without
  // this, clicking the same overlapping spot again after a row selection would resume mid-
  // cycle instead of starting fresh at the topmost-smallest node.
  function selectRow(designId: string, nodeId: string) {
    resetCycle();
    onSelectNode(designId, nodeId);
  }

  const designLabelById = useMemo(() => new Map(bundle.designs.map((d) => [d.id, d.label])), [bundle.designs]);
  const showDesignTag = bundle.designs.length > 1;

  const sectionsSorted = useMemo(() => bundle.sections.slice().sort((a, b) => a.order - b.order), [bundle.sections]);
  const groups = useMemo(() => {
    const bySection = new Map<string, SpecNode[]>(sectionsSorted.map((s) => [s.id, []]));
    const unsectioned: SpecNode[] = [];
    for (const n of bundle.nodes) {
      const bucket = n.sectionId ? bySection.get(n.sectionId) : undefined;
      (bucket ?? unsectioned).push(n);
    }
    const result: { key: string; label: string; nodes: SpecNode[] }[] = [];
    for (const s of sectionsSorted) {
      const nodes = (bySection.get(s.id) ?? []).sort((a, b) => a.badge - b.badge);
      if (nodes.length > 0) result.push({ key: s.id, label: s.name[lang] ?? '', nodes });
    }
    if (unsectioned.length > 0) {
      result.push({ key: '__none', label: t.noSectionLabel, nodes: unsectioned.sort((a, b) => a.badge - b.badge) });
    }
    return result;
  }, [bundle.nodes, sectionsSorted, lang, t.noSectionLabel]);

  const rowRefs = useRef(new Map<string, HTMLLIElement>());

  // 2-way binding: activating a node from the stage side (click/keyboard) must scroll its
  // table row into view, same as clicking the row activates the node on the stage.
  useEffect(() => {
    if (!activeNodeId) return;
    rowRefs.current.get(activeNodeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeNodeId]);

  const [paneEl, setPaneEl] = useState<HTMLDivElement | null>(null);
  const rowKey = useMemo(() => groups.map((g) => g.nodes.map((n) => n.id).join(',')).join('|'), [groups]);
  const visibleRows = useVisibleRows(paneEl, rowKey);
  const ruleLabel = (key: string) => {
    const target = refTargetOf(bundle, 'node', key.slice('node:'.length));
    return refChipLabel(target, key, lang, t.sharedRuleLabel);
  };

  if (!design) return null;

  return (
    <div className="sv-table-layout">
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
                  aria-label={`${n.badge}. ${n.name[lang]}`}
                  aria-pressed={n.id === activeNodeId}
                  onKeyDown={(e) => handleHotspotKeyDown(e, n)}
                >
                  <span className="sv-badge" data-sv-chip={n.id} style={badgeStyle(badgeById.get(n.id), zoom.scale)}>
                    {n.badge}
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

      <div className="sv-table-pane" ref={setPaneEl}>
        {/* The sheet stays screen-wide (see the component comment above), so the reader needs
            telling how much of it belongs to the design currently on the stage. */}
        <p className="sv-table-summary">
          {t.thisDesignCount(activeDesignCount)} · {t.screenTotalCount(screenTotalCount)}
          {logicCount > 0 && ` · ${t.logicSummaryCount(logicCount)}`}
        </p>
        {groups.map((group) => (
          <section key={group.key} className="sv-sheet-section">
            {/* A blank section name (an unnamed Section row upstream) used to render silently
                as an empty <td colSpan> in the nine-column grid; as a heading element it would
                instead announce "heading level 2" with nothing in it to a screen reader, while
                .sv-sheet-section + .sv-sheet-section still draws the divider above it. Skipping
                the heading keeps the section and its rows -- the grouping is still real, only
                the label is missing -- without asserting a heading that names nothing. */}
            {group.label && <h2 className="sv-section-heading">{group.label}</h2>}
            <ul className="sv-sheet" role="list">
              {group.nodes.map((n) => {
                const spec = bundle.specs[n.id];
                const isActive = n.id === activeNodeId;
                const chips = buildConstraintChips(n.itemType, spec, t);
                return (
                  <li
                    key={n.id}
                    ref={(el) => {
                      if (el) rowRefs.current.set(n.id, el);
                      else rowRefs.current.delete(n.id);
                    }}
                    // `sv-row` is load-bearing beyond styling: stage-navigation.test.ts
                    // asserts `.sv-row.active` follows the stage's keyboard selection, which
                    // is what guards the two-way binding below. Renaming it would silently
                    // retire that guard.
                    data-sv-row={n.id}
                    className={`sv-row${isActive ? ' active' : ''}${
                      n.designId === activeDesignId ? ' on-stage' : ''
                    }`}
                    tabIndex={0}
                    // aria-current, not aria-selected: `aria-selected` is only a supported
                    // attribute on a handful of implicit roles (row, gridcell, option, tab,
                    // treeitem, ...) and `listitem` -- what an `<li>` carries with no
                    // `role="listbox"`/`role="option"` on it or its parent -- isn't one of
                    // them, so assistive tech silently drops it. `aria-current` is valid on
                    // any element and says exactly what's true: this is the current item.
                    // (Not `role="listbox"`+`role="option"` either: that promises a single
                    // tabstop with arrow-key selection inside the list, but every row already
                    // carries its own tabIndex and the arrow keys are bound on the stage
                    // instead -- see use-stage-interaction.ts.)
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => selectRow(n.designId, n.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        selectRow(n.designId, n.id);
                      }
                    }}
                  >
                    <span className="sv-row-badge">{n.badge}</span>
                    <div className="sv-row-body">
                      <p className="sv-row-name">
                        {n.name[lang]}
                        {showDesignTag && (
                          <span className="sv-design-tag" title={designLabelById.get(n.designId)}>
                            {designLabelById.get(n.designId)}
                          </span>
                        )}
                      </p>
                      {/* Active row only: one per row would be 75 identical buttons on a dense design. */}
                      {isActive && <CopyLinkButton nodeId={n.id} />}
                      <p className="sv-chips">
                        {chips.map((chip) => (
                          <span key={chip.key} className={`sv-chip${chip.emphasis ? ' on' : ''}`}>
                            {chip.text}
                          </span>
                        ))}
                      </p>
                      {spec ? (
                        <SpecText className="sv-row-logic" text={spec.logic[lang] ?? ''} />
                      ) : (
                        <p className="sv-row-logic sv-unspecified">{t.unspecified}</p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <RuleStrip bundle={bundle} visibleIds={visibleRows} label={ruleLabel} t={t} />
      </div>
    </div>
  );
}
