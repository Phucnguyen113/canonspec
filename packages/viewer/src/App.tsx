import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { UiLocale, SpecBundle } from '@screen-spec/shared';
import { Backlinks } from './backlinks';
import { countByDesign } from './counts';
import { chromeFor } from './i18n';
import { resolveInitialSelection } from './initial-selection';
import { LogicPanel } from './logic-panel';
import { selectLogicItems } from './logic';
import { ExploreMode } from './modes/explore';
import { TableMode } from './modes/table';
import { recordReturn, restorePlan, shouldClearReturn, type ReturnPoint } from './return-point';
import { RefsContext } from './refs-context';
import { initialShowCodes, persistShowCodes, safeStorage } from './show-codes';

export interface AppProps {
  bundle: SpecBundle;
  initialNodeId?: string;
  itemLink?: (nodeId: string) => string;
  onActiveItemChange?: (nodeId: string | null) => void;
}

export function App({ bundle, initialNodeId, itemLink, onActiveItemChange }: AppProps) {
  const designsSorted = useMemo(() => bundle.designs.slice().sort((a, b) => a.order - b.order), [bundle.designs]);
  // A screen can have spec before it has a design. Then there is no stage to explore, tabulate or
  // reveal hotspots on: only business logic, and a plain note saying the design is missing.
  const hasDesign = designsSorted.length > 0;
  // A content language of the project's, not one of the app's own locales -- the bundle says which
  // it opened on and which others it carries.
  const [lang, setLang] = useState<string>(bundle.lang);
  const [showCodes, setShowCodes] = useState<boolean>(() => initialShowCodes(bundle, safeStorage()));
  const [mode, setMode] = useState<'explore' | 'table'>(bundle.mode);
  // Only languages this export actually holds text for. A button leading to a blank screen is a
  // product fault in a customer's hands, and the viewer deliberately does not fall back -- a gap
  // stays a gap -- so an untranslated language would show nothing at all behind its own button.
  const availableLanguages = useMemo(
    () =>
      bundle.languages.filter((language) =>
        bundle.nodes.some((node) => node.name[language.code]?.trim()) ||
        Object.values(bundle.specs).some((spec) => spec.logic[language.code]?.trim()) ||
        (bundle.logic ?? []).some((item) => item.logic[language.code]?.trim()),
      ),
    [bundle],
  );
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
    reportedRef.current = activeNodeId;
    onActiveItemChange?.(activeNodeId);
  }, [activeNodeId, onActiveItemChange]);

  useEffect(() => {
    if (!initial) return;
    rootRef.current?.querySelector(`[data-sv-item="${CSS.escape(initial.nodeId)}"]`)?.scrollIntoView({ block: 'center' });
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
  }

  function selectNode(designId: string, nodeId: string | null) {
    setActiveDesignId(designId);
    setActiveNodeId(nodeId);
  }

  const openItem = useCallback(
    (nodeId: string) => {
      const node = bundle.nodes.find((n) => n.id === nodeId);
      if (node) {
        setMode('explore');
        selectNode(node.designId, node.id);
        return;
      }
      rootRef.current?.querySelector(`[data-sv-item="${CSS.escape(nodeId)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    [bundle.nodes],
  );
  // One-step return after "Open full" from a peek. Both the table pane and the page are
  // captured and restored (see restorePlan): the chip may live in either, and following it can
  // move either.
  const [back, setBack] = useState<{ point: ReturnPoint; followedId: string } | null>(null);
  const [restore, setRestore] = useState<{ pane: number | null; window: number } | null>(null);
  const currentRef = useRef({ mode, activeDesignId, activeNodeId });
  currentRef.current = { mode, activeDesignId, activeNodeId };
  const followFromPeek = useCallback(
    (nodeId: string) => {
      const cur = currentRef.current;
      const pane = rootRef.current?.querySelector<HTMLElement>('.sv-table-pane');
      const point = recordReturn({
        mode: cur.mode,
        designId: cur.activeDesignId,
        nodeId: cur.activeNodeId,
        paneScrollTop: pane ? pane.scrollTop : null,
        windowScrollY: window.scrollY,
      });
      setBack({ point, followedId: nodeId });
      openItem(nodeId);
    },
    [openItem],
  );
  useEffect(() => {
    if (back && shouldClearReturn(back.point, activeNodeId, back.followedId)) setBack(null);
  }, [activeNodeId]);
  useEffect(() => {
    if (!restore) return;
    const pane = rootRef.current?.querySelector<HTMLElement>('.sv-table-pane');
    if (pane && restore.pane !== null) pane.scrollTop = restore.pane;
    window.scrollTo({ top: restore.window });
    setRestore(null);
  }, [restore]);
  function goBack() {
    if (!back) return;
    const p = back.point;
    setMode(p.mode);
    if (p.designId) setActiveDesignId(p.designId);
    setActiveNodeId(p.nodeId);
    setRestore(restorePlan(p));
    setBack(null);
  }
  const refsValue = useMemo(
    () => ({ bundle, lang, showCodes, t, openItem, peekDepth: 0, followFromPeek, itemLink }),
    [bundle, lang, showCodes, t, openItem, followFromPeek, itemLink],
  );

  return (
    <RefsContext.Provider value={refsValue}>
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
          <>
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
            <button
              type="button"
              aria-pressed={revealAll}
              className={`sv-btn${revealAll ? ' active' : ''}`}
              onClick={() => setRevealAll((on) => !on)}
            >
              {t.revealHotspots}
            </button>
          </>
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
          {availableLanguages.map((language) => (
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

      <LogicPanel bundle={bundle} lang={lang} highlightId={initial?.kind === 'logic' ? initial.nodeId : null} />

      {!hasDesign ? (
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
    </RefsContext.Provider>
  );
}
