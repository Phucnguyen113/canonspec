import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { SpecBundle } from '@screen-spec/shared';
import { RefChip } from './ref-chip';
import { rulesInView, stripOverflow } from './rule-strip';
import type { ViewerLabels } from './i18n';

// Tracks which rows are visible inside `root` with one IntersectionObserver (no scroll
// listeners). Rebuilt when the row set changes, disconnected on unmount.
export function useVisibleRows(root: HTMLElement | null, rowKey: string): string[] {
  const [visible, setVisible] = useState<string[]>([]);
  useEffect(() => {
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const seen = new Set<string>();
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

  useLayoutEffect(() => {
    setMax(null);
  }, [sig, expanded]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el || max !== null || expanded) return;
    const chips = Array.from(el.children).filter((c) => (c as HTMLElement).dataset.svStripChip) as HTMLElement[];
    if (chips.length === 0) return;
    const tops = [...new Set(chips.map((c) => c.offsetTop))].sort((a, b) => a - b);
    if (tops.length <= 2) {
      setMax(chips.length);
      return;
    }
    const limit = tops[1];
    // Leave room for the "+n" button on the second line.
    const fit = chips.filter((c) => c.offsetTop <= limit).length;
    setMax(Math.max(1, fit - 1));
  }, [max, expanded, sig]);

  if (keys.length === 0) return null;
  const { shown, hidden } = stripOverflow(keys, expanded || max === null ? keys.length : max);

  const chips = (
    <div className="sv-rule-strip-list" ref={listRef}>
      {shown.map((k) => (
        <span key={k} data-sv-strip-chip="1" className="sv-rule-strip-item">
          <RefChip kind="node" id={k.slice('node:'.length)} label={label(k)} />
        </span>
      ))}
      {hidden > 0 && (
        <button type="button" className="sv-rule-strip-more" onClick={() => setExpanded(true)}>
          {t.ruleStripMore(hidden)}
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
