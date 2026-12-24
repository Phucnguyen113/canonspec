import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ReadFilter, SpecBundle } from '@canonspec/shared';
import { Backlinks } from './backlinks';
import { countByDesign } from './counts';
import { chromeFor } from './i18n';
import { resolveInitialSelection } from './initial-selection';
import { LogicPanel } from './logic-panel';
import { selectLogicItems } from './logic';
import { ExploreMode } from './modes/explore';
import { TableMode } from './modes/table';
import { TableCards, type Reveal } from './modes/table-cards';
import { persistFlag, readFlag } from './flags';
import { SectionsContext } from './item-sections';
import { ReadContext } from './read-source';
import { availableLanguages, cardMatches, startMode, type ViewMode } from './read-model';
import { recordReturn, restorePlan, shouldClearReturn, type ReturnPoint } from './return-point';
import { RefsContext } from './refs-context';
import { initialShowCodes, persistShowCodes, safeStorage } from './show-codes';

export interface AppProps {
  bundle: SpecBundle;
  initialNodeId?: string;
  itemLink?: (nodeId: string) => string;
  onActiveItemChange?: (nodeId: string | null) => void;
  // Open in Table, optionally filtered by source state.
  initialMode?: 'table';
  mountDiagram?: (el: HTMLElement, source: string) => () => void;
  readFilter?: ReadFilter;
}

const OPEN_ALL_KEY = 'sv.tableOpenAll';

export function App({ bundle, initialNodeId, itemLink, onActiveItemChange, initialMode, readFilter, mountDiagram }: AppProps) {
  const designsSorted = useMemo(() => bundle.designs.slice().sort((a, b) => a.order - b.order), [bundle.designs]);
  // A screen can have spec before it has a design. Then there is no stage to explore, tabulate or
  // reveal hotspots on: only business logic, and a plain note saying the design is missing.
  const hasDesign = designsSorted.length > 0;
  // A content language of the project's, not one of the app's own locales -- the bundle says which
  // it opened on and which others it carries.
  const [lang, setLang] = useState<string>(bundle.lang);
  const [showCodes, setShowCodes] = useState<boolean>(() => initialShowCodes(bundle, safeStorage()));
  const [chosenMode, setMode] = useState<ViewMode>(() => startMode(bundle, initialMode));
  // The block's cards when there are any; without one Table lists the design items (table.tsx).
  const { reading } = bundle;
  const mode: ViewMode = !hasDesign && reading ? 'table' : chosenMode;
  const cards = mode === 'table' && reading ? reading : null;
  // Seeded once from the option: Table remounts on every mode switch, and a filter the reader
  // cleared must stay cleared when they come back to it.
  const [readFilterState, setReadFilter] = useState<ReadFilter | null>(readFilter ?? null);
  // `Mở hết`, and the count that puts every section back to its default when it or the filter changes.
  const [openAll, setOpenAll] = useState<boolean>(() => readFlag(OPEN_ALL_KEY));
  const [epoch, setEpoch] = useState(0);
  // A filter opens what it matches until the reader opens or closes everything themselves.
  const [filterOpens, setFilterOpens] = useState(true);
  const sections = useMemo(
    () => ({ openAll, epoch, filter: filterOpens ? readFilterState : null }),
    [openAll, epoch, filterOpens, readFilterState],
  );
  const changeFilter = useCallback((filter: ReadFilter | null) => {
    setReadFilter(filter);
    setFilterOpens(true);
    setEpoch((n) => n + 1);
  }, []);
  // Done by Table's cards once they are there: they may not be mounted, or filtered out, yet.
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const readContext = useMemo(() => ({ pieces: reading?.pieces ?? {}, designs: bundle.designs }), [reading, bundle.designs]);
  // Only languages the export holds text for, reading cards included (read-model.ts).
  const languages = useMemo(() => availableLanguages(bundle), [bundle]);
  // Resolved once against the first bundle: it only decides where the viewer opens, so a later
  // bundle update must not yank the reader back to the linked item.
  const [initial] = useState(() => resolveInitialSelection(bundle, initialNodeId));
  const [activeDesignId, setActiveDesignId] = useState<string>(
    initial?.kind === 'node' ? initial.designId : (designsSorted[0]?.id ?? ''),
  );
  const [activeNodeId, setActiveNodeId] = useState<string | null>(initial?.kind === 'node' ? initial.nodeId : null);
  const rootRef = useRef<HTMLDivElement>(null);
  // Changes only: the mount itself is the host's own ?item=, and reporting the initial null for a
  // business-logic deep link (which never becomes activeNodeId) would strip the link it came from.
  const reportedRef = useRef(activeNodeId);
  useEffect(() => {
    if (reportedRef.current === activeNodeId) return;
    const report = () => {
      reportedRef.current = activeNodeId;
      onActiveItemChange?.(activeNodeId);
    };
    if (!cards) return report();
    // Table's cards move the active item as the reader scrolls. The host mirrors it into the address bar,
    // and browsers cap how often a page may do that (Safari throws past ~100 calls), so only the
    // item the reader settles on is reported.
    const timer = window.setTimeout(report, 400);
    return () => window.clearTimeout(timer);
  }, [activeNodeId, onActiveItemChange, cards !== null]);

  useEffect(() => {
    if (!initial) return;
    const id = CSS.escape(initial.nodeId);
    rootRef.current?.querySelector(`[data-sv-item="${id}"], [data-sv-card="${id}"]`)?.scrollIntoView({ block: 'center' });
  }, [initial]);
  // Session state only -- no storage API, so the offline export behaves the same. Deliberately
  // NOT reset by selectDesign: a reader who asked to see the hotspots wants them on the next
  // design too. Default off because the densest real designs carry 75 items, and showing all
  // of those at rest buries the design the reader came to read.
  const [revealAll, setRevealAll] = useState(false);
  const t = chromeFor(lang, bundle.chrome);
  // A design carrying no items is absent from this map, so every read goes through `?? 0`
  // -- see counts.ts. That zero is what marks a design as "nothing to check here".
  const countsByDesign = useMemo(() => countByDesign(bundle.nodes), [bundle.nodes]);
  const activeDesignCount = countsByDesign.get(activeDesignId) ?? 0;
  // Counted separately from the design totals, never folded into them: countByDesign answers
  // "how many items are on THIS image", and a business-logic item is on none of them. Folding
  // it in would send a reader looking for a badge that is not there -- the same failure the
  // BL- prefix exists to prevent.
  const logicCount = selectLogicItems(bundle).length;

  function selectDesign(designId: string) {
    setActiveDesignId(designId);
    setActiveNodeId(null);
    if (cards) setReveal({ designId });
  }

  function selectNode(designId: string, nodeId: string | null) {
    setActiveDesignId(designId);
    setActiveNodeId(nodeId);
  }

  const current = { mode, onCards: cards !== null, activeDesignId, activeNodeId, filter: readFilterState };
  const currentRef = useRef(current);
  currentRef.current = current;
  const openItem = useCallback(
    (nodeId: string) => {
      const node = bundle.nodes.find((n) => n.id === nodeId);
      // Among Table's cards a followed ref stays there: selecting the node scrolls to its card, and a card
      // with no box (a part, an item off the design) is scrolled to directly.
      const { onCards, filter, activeNodeId: activeId } = currentRef.current;
      const card = reading?.cards.find((c) => c.id === nodeId);
      // A card the filter hides cannot be followed to: the filter goes, as the reader asked for the card.
      const unhide = () => {
        if (card && filter && !cardMatches(card, filter)) changeFilter(null);
      };
      if (node) {
        if (!onCards) setMode('explore');
        else unhide();
        // Already the active one: selecting it again would scroll nowhere.
        if (onCards && card && node.id === activeId) setReveal({ cardId: nodeId });
        selectNode(node.designId, node.id);
        return;
      }
      const inPanel = onCards ? null : rootRef.current?.querySelector(`[data-sv-item="${CSS.escape(nodeId)}"]`);
      if (inPanel) {
        inPanel.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } else if (card) {
        // Only Table holds it: a draft rule, or an item off the design.
        setMode('table');
        unhide();
        setReveal({ cardId: nodeId });
      }
    },
    [bundle.nodes, reading, changeFilter],
  );
  // One-step return after "Open full" from a peek. Both the table pane and the page are
  // captured and restored (see restorePlan): the chip may live in either, and following it can
  // move either.
  const [back, setBack] = useState<{ point: ReturnPoint; followedId: string; filter: ReadFilter | null } | null>(null);
  const [restore, setRestore] = useState<{ pane: number | null; window: number } | null>(null);
  const followFromPeek = useCallback(
    (nodeId: string) => {
      const cur = currentRef.current;
      const pane = rootRef.current?.querySelector<HTMLElement>('.sv-table-pane, .sv-read-pane');
      const point = recordReturn({
        mode: cur.mode,
        designId: cur.activeDesignId,
        nodeId: cur.activeNodeId,
        paneScrollTop: pane ? pane.scrollTop : null,
        windowScrollY: window.scrollY,
      });
      setBack({ point, followedId: nodeId, filter: cur.filter });
      openItem(nodeId);
    },
    [openItem],
  );
  // The item the focus moved to by scrolling Table's cards: not a choice, so the pill stays.
  const scrolledToRef = useRef<string | null>(null);
  useEffect(() => {
    if (scrolledToRef.current !== null && scrolledToRef.current === activeNodeId) return;
    scrolledToRef.current = null;
    if (back && shouldClearReturn(back.point, activeNodeId, back.followedId)) setBack(null);
  }, [activeNodeId]);
  useEffect(() => {
    if (!restore) return;
    const pane = rootRef.current?.querySelector<HTMLElement>('.sv-table-pane, .sv-read-pane');
    if (pane && restore.pane !== null) pane.scrollTop = restore.pane;
    window.scrollTo({ top: restore.window });
    setRestore(null);
  }, [restore]);
  function goBack() {
    if (!back) return;
    const p = back.point;
    setMode(p.mode);
    if (back.filter !== readFilterState) changeFilter(back.filter);
    if (p.designId) setActiveDesignId(p.designId);
    setActiveNodeId(p.nodeId);
    setRestore(restorePlan(p));
    setBack(null);
  }
  const refsValue = useMemo(
    () => ({ bundle, lang, showCodes, t, openItem, peekDepth: 0, followFromPeek, itemLink, mountDiagram }),
    [bundle, lang, showCodes, t, openItem, followFromPeek, itemLink, mountDiagram],
  );

  return (
    <RefsContext.Provider value={refsValue}>
    <ReadContext.Provider value={readContext}>
    <SectionsContext.Provider value={sections}>
    <div className="sv-root" ref={rootRef}>
      <div className="sv-toolbar">
        {designsSorted.length > 1 && (
          <div className="sv-tabs" role="tablist" aria-label={t.designLabel}>
            {designsSorted.map((d) => {
              const count = countsByDesign.get(d.id) ?? 0;
              return (
                <button
                  key={d.id}
                  type="button"
                  role="tab"
                  aria-selected={d.id === activeDesignId}
                  // Labels repeat across designs in real files (two different designs can both
                  // be "…/Basic Information"), so the count is often the only thing telling
                  // them apart -- it belongs in the accessible name, not just the visuals.
                  aria-label={`${d.label} — ${t.thisDesignCount(count)}`}
                  title={d.label}
                  className={`sv-btn${d.id === activeDesignId ? ' active' : ''}${count === 0 ? ' empty' : ''}`}
                  onClick={() => selectDesign(d.id)}
                >
                  <span className="sv-tab-label">{d.label}</span>
                  <span className="sv-tab-count">{count}</span>
                </button>
              );
            })}
          </div>
        )}
        {hasDesign && (
          <div className="sv-mode-switch" role="tablist" aria-label="mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'explore'}
              className={`sv-btn${mode === 'explore' ? ' active' : ''}`}
              onClick={() => setMode('explore')}
            >
              {t.modeExplore}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'table'}
              className={`sv-btn${mode === 'table' ? ' active' : ''}`}
              onClick={() => setMode('table')}
            >
              {t.modeTable}
            </button>
          </div>
        )}
        {hasDesign && (
          <button
            type="button"
            aria-pressed={revealAll}
            className={`sv-btn${revealAll ? ' active' : ''}`}
            onClick={() => setRevealAll((on) => !on)}
          >
            {t.revealHotspots}
          </button>
        )}
        <button
          type="button"
          aria-pressed={showCodes}
          className={`sv-btn sv-codes-toggle${showCodes ? ' active' : ''}`}
          onClick={() => {
            const next = !showCodes;
            setShowCodes(next);
            persistShowCodes(next, safeStorage());
          }}
        >
          {t.showCodes}
        </button>
        {(bundle.refs?.incoming[`screen:${bundle.screen.id}`]?.length ?? 0) > 0 && (
          <details className="sv-screen-backlinks">
            <summary className="sv-btn">{t.backlinksTitle(bundle.refs!.incoming[`screen:${bundle.screen.id}`].length)}</summary>
            <div className="sv-screen-backlinks-pop">
              <Backlinks refKey={`screen:${bundle.screen.id}`} />
            </div>
          </details>
        )}
        <span className="sv-spacer" />
        <div className="sv-lang-switch" role="group" aria-label="language">
          {languages.map((language) => (
            <button
              key={language.code}
              type="button"
              aria-label={`${t.switchLanguagePrefix} ${language.label}`}
              aria-pressed={language.code === lang}
              className={`sv-btn${language.code === lang ? ' active' : ''}`}
              onClick={() => setLang(language.code)}
            >
              {language.label}
            </button>
          ))}
        </div>
      </div>

      {/* The cards hold every rule as a card of its own (the screen parts), so the panel would repeat them. */}
      {!cards && (
        <LogicPanel bundle={bundle} lang={lang} highlightId={initial?.kind === 'logic' ? initial.nodeId : null} />
      )}

      {cards ? (
        <TableCards
          bundle={bundle}
          reading={cards}
          lang={lang}
          hasDesign={hasDesign}
          activeDesignId={activeDesignId}
          activeNodeId={activeNodeId}
          revealAll={revealAll}
          summary={[t.thisDesignCount(activeDesignCount), t.screenTotalCount(bundle.nodes.length), ...(logicCount > 0 ? [t.logicSummaryCount(logicCount)] : [])].join(' · ')}
          openAll={openAll}
          onToggleOpenAll={() => {
            setOpenAll(!openAll);
            persistFlag(OPEN_ALL_KEY, !openAll);
            setFilterOpens(false);
            setEpoch(epoch + 1);
          }}
          filter={readFilterState}
          onFilterChange={changeFilter}
          onSelectNode={selectNode}
          onScrollTo={(designId, nodeId) => {
            scrolledToRef.current = nodeId;
            selectNode(designId, nodeId);
          }}
          reveal={reveal}
          onRevealed={() => setReveal(null)}
        />
      ) : !hasDesign ? (
        <p className="sv-no-design">{t.noDesign}</p>
      ) : mode === 'explore' ? (
        <ExploreMode
          bundle={bundle}
          lang={lang}
          activeDesignId={activeDesignId}
          activeNodeId={activeNodeId}
          activeDesignCount={activeDesignCount}
          revealAll={revealAll}
          onSelectNode={(nodeId) => selectNode(activeDesignId, nodeId)}
        />
      ) : (
        <TableMode
          bundle={bundle}
          lang={lang}
          activeDesignId={activeDesignId}
          activeNodeId={activeNodeId}
          activeDesignCount={activeDesignCount}
          screenTotalCount={bundle.nodes.length}
          logicCount={logicCount}
          revealAll={revealAll}
          onSelectNode={selectNode}
        />
      )}
      {back && (
        <button type="button" className="sv-return-pill" onClick={goBack}>
          {t.backToReading}
        </button>
      )}
    </div>
    </SectionsContext.Provider>
    </ReadContext.Provider>
    </RefsContext.Provider>
  );
}
