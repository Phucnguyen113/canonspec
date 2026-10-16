'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { SpecRefTarget } from '@screen-spec/shared';
import { searchRefTargets } from '@/lib/actions/spec-refs';
import { useSpecRefs } from '@/components/spec-ref-context';

const SEARCH_DEBOUNCE_MS = 150;

export function SpecRefPicker({
  onPick,
  onCancel,
  filter,
}: {
  onPick: (target: SpecRefTarget) => void;
  onCancel: () => void;
  /** Keeps only the targets it returns true for (e.g. nodes of one screen). */
  filter?: (target: SpecRefTarget) => boolean;
}) {
  const refs = useSpecRefs();
  const t = useTranslations('SpecRefs');
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SpecRefTarget[]>([]);
  const [active, setActive] = useState(0);
  // The trimmed query the current `results` answer; searching is derived from it, not stored.
  const [settled, setSettled] = useState('');
  // Callers pass an inline function; reading it through a ref keeps a new identity from restarting the search.
  const filterRef = useRef(filter);
  useEffect(() => {
    filterRef.current = filter;
  });
  const projectId = refs?.projectId;
  const language = refs?.language;
  const screenId = refs?.screenId;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!projectId || !language) return;
    const q = query.trim();
    // An empty query needs no reset: the list is only rendered while there is a query.
    if (!q) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      let found: SpecRefTarget[] = [];
      try {
        const result = await searchRefTargets(projectId, q, language, screenId);
        if (result.success) found = filterRef.current ? result.data.filter(filterRef.current) : result.data;
      } catch {
        // A rejected search settles as "no results" instead of "Searching..." forever.
      }
      if (cancelled) return;
      setSettled(q);
      setResults(found);
      setActive(0);
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, projectId, language, screenId]);

  const searching = query.trim() !== settled;
  // Results answer `settled`; only show/pick them while that is still the current query.
  const shown = searching || !query.trim() ? [] : results;

  if (!refs) return null;

  return (
    <div className="flex flex-col gap-1 border-t border-line px-2 py-1.5">
      <label htmlFor={inputId} className="sr-only">
        {t('pickerLabel')}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={inputId}
          ref={inputRef}
          value={query}
          placeholder={t('pickerPlaceholder')}
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls={`${inputId}-list`}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, shown.length - 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (shown[active]) onPick(shown[active]);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onCancel();
            }
          }}
          className="input h-8 flex-1 text-sm"
        />
        <button type="button" onClick={onCancel} className="btn btn-outline btn-sm">
          {t('pickerCancel')}
        </button>
      </div>
      {query.trim() && (
        <ul id={`${inputId}-list`} role="listbox" className="max-h-56 overflow-y-auto rounded-md border border-line bg-surface">
          {searching && <li className="px-2 py-1.5 text-sm text-ink-faint">{t('pickerSearching')}</li>}
          {!searching && shown.length === 0 && <li className="px-2 py-1.5 text-sm text-ink-faint">{t('pickerEmpty')}</li>}
          {shown.map((target, i) => (
            <li key={target.key} role="option" aria-selected={i === active}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => onPick(target)}
                className={`flex w-full items-baseline gap-2 px-2 py-1.5 text-left text-sm ${i === active ? 'bg-accent-soft' : ''}`}
              >
                <span className="font-mono text-[11px] text-ink-faint uppercase">{target.kind}</span>
                <span className="truncate">{target.label}</span>
                {target.screenName && target.kind !== 'screen' && <span className="ml-auto shrink-0 text-xs text-ink-faint">{target.screenName}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
