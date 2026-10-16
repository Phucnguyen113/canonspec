import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { RefsContext } from './refs-context';
import type { SpecBundle } from '@screen-spec/shared';
import { RefChip } from './ref-chip';
import { fitCount, stripToggleState, rulesInView, stripOverflow } from './rule-strip';
import type { ViewerLabels } from './i18n';

// Tracks which rows are visible inside `root` with one IntersectionObserver (no scroll
// listeners). Rebuilt when the row set changes, disconnected on unmount.
export function useVisibleRows(root: HTMLElement | null, rowKey: string): string[] {
  const [visible, setVisible] = useState<string[]>([]);
  useEffect(() => {
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const seen = new Set<string>();
    setVisible([]);
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.svRow;
          if (!id) continue;
          if (e.isIntersecting) seen.add(id);
          else seen.delete(id);
        }
        setVisible([...seen]);
      },
      { root },
    );
    root.querySelectorAll<HTMLElement>('[data-sv-row]').forEach((el) => obs.observe(el));
    return () => obs.disconnect();
  }, [root, rowKey]);
  return visible;
}

export function RuleStrip({
  bundle,
  visibleIds,
  label,
  t,
}: {
  bundle: SpecBundle;
  visibleIds: readonly string[];
  label: (key: string) => string;
  t: ViewerLabels;
}) {
  const keys = rulesInView(visibleIds, bundle);
  const [expanded, setExpanded] = useState(false);
  const [compactOpen, setCompactOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  // How many chips fit in two lines; null = not measured yet / unavailable -> show all.
  const [max, setMax] = useState<number | null>(null);
  const sig = keys.join('|');
  const ctx = useContext(RefsContext);
  const lang = ctx?.lang;
  const showCodes = ctx?.showCodes;
  const widthRef = useRef(0);

  useLayoutEffect(() => {
    setMax(null);
  }, [sig, lang, showCodes, compactOpen]);

  // Re-measure when the list's width changes (window resize, layout switch).
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(() => {
      const w = el.getBoundingClientRect().width;
      if (w !== widthRef.current) {
        widthRef.current = w;
        setMax(null);
      }
    });
    obs.observe(el);
    return () => obs.disconnect();
  }, [keys.length > 0]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || max !== null || expanded) return;
    // Hidden (compact mobile mode): offsets would all be 0, so wait until it is shown.
    if (el.getClientRects().length === 0) return;
    const chips = Array.from(el.children).filter((c) => (c as HTMLElement).dataset.svStripChip) as HTMLElement[];
    if (chips.length === 0) return;
    const probe = el.querySelector<HTMLElement>('[data-sv-strip-probe]');
    setMax(fitCount(chips.map((c) => c.offsetTop), probe?.offsetTop));
  }, [max, expanded, sig, lang, showCodes, compactOpen]);

  if (keys.length === 0) return null;
  const { shown, hidden } = stripOverflow(keys, expanded || max === null ? keys.length : max);

  const toggle = stripToggleState({ expanded, hidden, measured: max !== null });
  const chips = (
    <div className={`sv-rule-strip-list${max === null && !expanded ? ' is-measuring' : ''}`} ref={listRef}>
      {shown.map((k) => (
        <span key={k} data-sv-strip-chip="1" className="sv-rule-strip-item">
          <RefChip kind="node" id={k.slice('node:'.length)} label={label(k)} />
        </span>
      ))}
      {max === null && !expanded && (
        <span className="sv-rule-strip-more sv-rule-strip-probe" data-sv-strip-probe="1" aria-hidden="true">
          {t.ruleStripMore(keys.length)}
        </span>
      )}
      {toggle && (
        <button type="button" className="sv-rule-strip-more" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {toggle === 'less' ? t.ruleStripLess : t.ruleStripMore(hidden || keys.length)}
        </button>
      )}
    </div>
  );

  return (
    <div className={`sv-rule-strip${compactOpen ? ' is-open' : ''}`}>
      <button type="button" className="sv-rule-strip-compact" aria-expanded={compactOpen} onClick={() => setCompactOpen((v) => !v)}>
        {t.ruleStripCompact(keys.length)}
      </button>
      <div className="sv-rule-strip-body">
        <span className="sv-rule-strip-title">{t.ruleStripTitle}</span>
        {chips}
      </div>
    </div>
  );
}
