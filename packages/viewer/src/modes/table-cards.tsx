import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ReadFilter, SpecBundle, SpecBundleReading } from '@canonspec/shared';
import { chromeFor } from '../i18n';
import { otherNameLang, readTabs, type ReadTab } from '../read-model';
import { Backlinks } from '../backlinks';
import { ItemSections, ScreenSections } from '../item-sections';
import { ReadCard } from '../read-card';
import { ReadHeader } from '../read-header';
import { persistFlag, readFlag } from '../flags';
import { refChipLabel, refTargetOf } from '../refs';
import { RuleStrip, useVisibleRows } from '../rule-strip-view';
import { StagePanel } from '../stage-panel';

export const OTHER_NAME_KEY = 'sv.readOtherName';

// A scroll the viewer starts (box click, tab click) is quiet: the scroll-follow ignores the cards
// passing under the pane, so the focus does not flicker across them. A long smooth scroll outlasts
// any fixed time, so quiet lasts until the pane has not moved for SETTLE_MS (or QUIET_START_MS
// when it never starts moving: the target was already in place).
const QUIET_START_MS = 250;
const SETTLE_MS = 150;
// A card showing less than this below the bar is the tail of what was read, not what is being read.
const SLIVER_PX = 12;

/** What App asks the cards to bring into view: a card, or the first card of a design. */
export type Reveal = { cardId: string } | { designId: string };

export interface TableCardsProps {
  bundle: SpecBundle;
  reading: SpecBundleReading;
  lang: string;
  hasDesign: boolean;
  activeDesignId: string;
  activeNodeId: string | null;
  revealAll: boolean;
  // The counts line, as in Table without a block.
  summary: string;
  openAll: boolean;
  onToggleOpenAll: () => void;
  // Owned by App, so a cleared filter stays cleared when the reader leaves Table and comes back.
  filter: ReadFilter | null;
  onFilterChange: (filter: ReadFilter | null) => void;
  onSelectNode: (designId: string, nodeId: string | null) => void;
  // The focus followed the scroll to this item; the reader did not pick it.
  onScrollTo: (designId: string, nodeId: string) => void;
  reveal: Reveal | null;
  onRevealed: () => void;
}

// Table over a reading block (design 2026-12-24 merge-read-into-table): the design on the left, sticky; the
// cards on the right, grouped by area tabs. A box click scrolls to its card; scrolling the cards
// moves the focus on the design to the topmost visible card. With no design, cards only.
export function TableCards({
  bundle,
  reading,
  lang,
  hasDesign,
  activeDesignId,
  activeNodeId,
  revealAll,
  summary,
  openAll,
  onToggleOpenAll,
  filter,
  onFilterChange,
  onSelectNode,
  onScrollTo,
  reveal,
  onRevealed,
}: TableCardsProps) {
  const t = chromeFor(lang, bundle.chrome);
  const tabs = useMemo(() => readTabs(reading, bundle.sections, filter), [reading, bundle.sections, filter]);
  const other = useMemo(() => otherNameLang(bundle, lang), [bundle, lang]);
  const [showOther, setShowOther] = useState<boolean>(() => readFlag(OTHER_NAME_KEY));
  // AC_CONTEXT heads every AC list; a screen with no AC at all would never show it, so the
  // header carries it then.
  const acContextAlone = useMemo(() => {
    const anyAc = reading.screenGroup.acs.length > 0 || reading.cards.some((c) => c.acs.length > 0);
    return anyAc ? '' : (reading.acContext?.[lang] ?? '').trim();
  }, [reading, lang]);
  const linkable = useMemo(() => new Set([...bundle.nodes, ...(bundle.logic ?? [])].map((n) => n.id)), [bundle.nodes, bundle.logic]);
  const designLabel = useMemo(
    () => new Map(bundle.designs.length > 1 ? bundle.designs.map((d) => [d.id, d.label]) : []),
    [bundle.designs],
  );
  const designOf = useMemo(() => new Map(bundle.nodes.map((n) => [n.id, n.designId])), [bundle.nodes]);

  const [paneEl, setPaneEl] = useState<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  // The last selection made from the list (a card click or the scroll-follow): the stage shows
  // it, but the pane does not scroll to it and the stage does not take focus.
  const listPickRef = useRef<string | null>(null);
  const quietRef = useRef(false);
  const settleTimerRef = useRef(0);
  // When the quiet ends the focus is checked again, since the reader may have scrolled meanwhile:
  // after a box click it stays on that box while its card is still in view; otherwise (a tab click,
  // or the reader scrolled away) it moves to the topmost visible card.
  const keepRef = useRef<string | null>(null);
  const followRef = useRef<(keep: string | null) => void>(() => {});
  const activeRef = useRef(activeNodeId);
  activeRef.current = activeNodeId;

  function pickFromList(nodeId: string, select: (designId: string, nodeId: string) => void) {
    const designId = designOf.get(nodeId);
    if (!designId) return;
    listPickRef.current = nodeId;
    select(designId, nodeId);
  }

  function settleAfter(ms: number) {
    window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      quietRef.current = false;
      followRef.current(keepRef.current);
      keepRef.current = null;
    }, ms);
  }

  function scrollQuietly(el: Element | null | undefined, keep: string | null) {
    if (!el) return;
    quietRef.current = true;
    keepRef.current = keep;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    settleAfter(QUIET_START_MS);
  }

  // A card click: focusing the card can nudge the pane, which must not hand the focus to the card
  // above it.
  function pickCard(nodeId: string) {
    quietRef.current = true;
    keepRef.current = nodeId;
    settleAfter(QUIET_START_MS);
    pickFromList(nodeId, onSelectNode);
  }

  useEffect(() => () => window.clearTimeout(settleTimerRef.current), []);

  const rowKey = useMemo(() => tabs.map((tab) => tab.cards.map((c) => c.id).join(',')).join('|'), [tabs]);
  const visibleRows = useVisibleRows(paneEl, rowKey);
  const ruleLabel = (key: string) => refChipLabel(refTargetOf(bundle, 'node', key.slice('node:'.length)), key, lang, t.sharedRuleLabel);

  // A filter set from the header starts the reader at the top of what it keeps.
  function setFilter(next: ReadFilter | null) {
    onFilterChange(next);
    if (paneEl) paneEl.scrollTop = 0;
  }

  // A selection from the stage (box click, arrow keys, a ref chip) scrolls its card into view.
  // Such a selection also drops the list-pick mark, so a later selection of that node from
  // elsewhere still scrolls. A list pick keeps it: the stage's focus effect reads it too, and
  // Preact runs this (parent) effect before the stage's.
  useEffect(() => {
    const fromList = listPickRef.current === activeNodeId;
    if (!fromList) listPickRef.current = null;
    if (!activeNodeId || !paneEl || fromList || reveal) return;
    scrollQuietly(paneEl.querySelector(`[data-sv-item="${CSS.escape(activeNodeId)}"]`), activeNodeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNodeId, paneEl]);

  // Handed back once done, so a later mount does not scroll again.
  useEffect(() => {
    if (!reveal || !paneEl) return;
    const id =
      'cardId' in reveal
        ? reveal.cardId
        : tabs.flatMap((tab) => tab.cards).find((c) => c.nodeId && designOf.get(c.nodeId) === reveal.designId)?.id;
    if (id) scrollQuietly(paneEl.querySelector(`[data-sv-card="${CSS.escape(id)}"]`), id);
    onRevealed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal, paneEl]);

  // Focus follows the scroll: the topmost visible card with a box becomes the active node.
  useEffect(() => {
    if (!paneEl || !hasDesign || typeof IntersectionObserver === 'undefined') return;
    const visible = new Set<HTMLElement>();
    const top = tabsRef.current?.offsetHeight ?? 0;
    function follow(keep: string | null) {
      const pane = paneEl!.getBoundingClientRect();
      const line = pane.top + top;
      if (keep !== null) {
        // Anywhere in the pane: the last cards cannot be scrolled up to the bar.
        const kept = paneEl!.querySelector(`[data-sv-card="${CSS.escape(keep)}"]`)?.getBoundingClientRect();
        if (kept && kept.bottom > line && kept.top < pane.bottom) return;
      }
      let best: HTMLElement | null = null;
      let bestTop = Infinity;
      for (const el of visible) {
        const { top: y, bottom } = el.getBoundingClientRect();
        if (bottom - line < SLIVER_PX) continue;
        if (y < bestTop) {
          bestTop = y;
          best = el;
        }
      }
      const id = best?.dataset.svItem;
      if (id && id !== activeRef.current) pickFromList(id, onScrollTo);
    }
    followRef.current = follow;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) visible.add(e.target as HTMLElement);
          else visible.delete(e.target as HTMLElement);
        }
        if (!quietRef.current) follow(null);
      },
      // The upper half of the pane, below the sticky tabs: a card counts once it reaches it.
      { root: paneEl, rootMargin: `-${top}px 0px -50% 0px` },
    );
    for (const el of paneEl.querySelectorAll<HTMLElement>('[data-sv-item]')) observer.observe(el);
    return () => {
      observer.disconnect();
      // Without a design the effect stops early on its next run; a stale follow must not outlive it.
      followRef.current = () => {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneEl, hasDesign, tabs, designOf]);

  // The active tab follows the scroll: the last group whose top has passed under the tabs.
  useEffect(() => {
    if (!paneEl) return;
    let frame = 0;
    function update() {
      frame = 0;
      const pane = paneEl!;
      const groups = Array.from(pane.querySelectorAll<HTMLElement>('[data-sv-group]'));
      if (groups.length === 0) return setActiveTab(null);
      const line = (tabsRef.current?.getBoundingClientRect().bottom ?? pane.getBoundingClientRect().top) + 4;
      const atEnd = pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2;
      let current = groups[0];
      for (const g of groups) if (g.getBoundingClientRect().top <= line) current = g;
      setActiveTab((atEnd && pane.scrollTop > 0 ? groups[groups.length - 1] : current).dataset.svGroup ?? null);
    }
    function onScroll() {
      if (quietRef.current) settleAfter(SETTLE_MS);
      if (!frame) frame = requestAnimationFrame(update);
    }
    update();
    paneEl.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      paneEl.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [paneEl, tabs]);

  function tabLabel(tab: ReadTab): string {
    if (tab.label === 'none') return t.noSectionLabel;
    if (tab.label === 'parts') return t.readPartsTab;
    if (tab.label === 'screen') return t.readScreenTab;
    // An unnamed section still needs something on its tab button: its code.
    return tab.label[lang]?.trim() || (bundle.sections.find((sec) => sec.id === tab.id)?.code ?? '');
  }

  const otherLang = showOther ? other : null;

  return (
    <div className={`sv-read-layout${hasDesign ? '' : ' no-design'}`}>
      {hasDesign && (
        <StagePanel
          bundle={bundle}
          lang={lang}
          activeDesignId={activeDesignId}
          activeNodeId={activeNodeId}
          revealAll={revealAll}
          onSelectNode={(designId, nodeId) => {
            listPickRef.current = null;
            onSelectNode(designId, nodeId);
          }}
          quietIdRef={listPickRef}
        />
      )}
      <div className="sv-read-pane" ref={setPaneEl}>
        <ReadHeader
          bundle={bundle}
          reading={reading}
          t={t}
          filter={filter}
          onFilter={(f) => setFilter(f)}
          acContextAlone={acContextAlone}
        >
          {other && (
            <button
              type="button"
              aria-pressed={showOther}
              className={`sv-btn${showOther ? ' active' : ''}`}
              onClick={() => {
                setShowOther(!showOther);
                persistFlag(OTHER_NAME_KEY, !showOther);
              }}
            >
              {t.otherNameToggle(other.code, other.label)}
            </button>
          )}
          {filter && (
            <span className="sv-read-filter">
              {t.readFilterOn(filter)}
              <button type="button" className="sv-btn" onClick={() => setFilter(null)}>
                {t.readFilterClear}
              </button>
            </span>
          )}
        </ReadHeader>
        {hasDesign && <p className="sv-table-summary">{summary}</p>}
        <div className="sv-read-bar" ref={tabsRef}>
          <div className="sv-read-tabs" role="tablist">
            {tabs.length > 1 &&
              tabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={tab.id === activeTab}
                  className={`sv-btn${tab.id === activeTab ? ' active' : ''}`}
                  onClick={() => {
                    setActiveTab(tab.id);
                    scrollQuietly(paneEl?.querySelector(`[data-sv-group="${CSS.escape(tab.id)}"]`), null);
                  }}
                >
                  {tabLabel(tab)}
                </button>
              ))}
          </div>
          {/* In the sticky bar, so it stays in reach halfway down the screen. */}
          <button type="button" className="sv-btn sv-open-all" onClick={onToggleOpenAll}>
            {openAll ? t.closeAllSections : t.openAllSections}
          </button>
        </div>
        {tabs.length === 0 && <p className="sv-read-empty">{filter ? t.readFilterEmpty : t.readEmpty}</p>}
        {tabs.map((tab) => (
          <section key={tab.id} className="sv-read-group" data-sv-group={tab.id}>
            {tabLabel(tab) && <h2 className="sv-section-heading">{tabLabel(tab)}</h2>}
            {tab.cards.map((card) => (
              <ReadCard
                key={card.id}
                card={card}
                lang={lang}
                t={t}
                otherLang={otherLang}
                active={card.nodeId !== null && card.nodeId === activeNodeId}
                hasDesign={hasDesign}
                linkable={linkable.has(card.id)}
                designLabel={card.nodeId ? designLabel.get(designOf.get(card.nodeId) ?? '') : undefined}
                onSelect={card.nodeId && hasDesign ? () => pickCard(card.nodeId!) : undefined}
              >
                <ItemSections nodeId={card.id} lang={lang} t={t} />
                {/* As the rules panel shows it: where a rule is used. */}
                {card.kind === 'part' && <Backlinks refKey={`node:${card.id}`} withoutRules />}
              </ReadCard>
            ))}
            {tab.screen && (
              <div className="sv-read-card is-screen">
                <ScreenSections acs={tab.screen.acs} questions={tab.screen.questions} acContext={reading.acContext} lang={lang} t={t} />
              </div>
            )}
          </section>
        ))}
        <RuleStrip bundle={bundle} visibleIds={visibleRows} label={ruleLabel} t={t} />
      </div>
    </div>
  );
}
