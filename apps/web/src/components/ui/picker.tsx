'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Popover } from '@/components/ui/popover';
import { Avatar } from '@/components/ui/person';

export type PickerOption = {
  id: string;
  label: string;
  /** Second line, e.g. `@login` for a person. Also searched. */
  sublabel?: string | null;
  square?: boolean;
};

/**
 * "+ Add person" style picker: a button that opens a searchable list. Replaces the native
 * <select>s that listed every user by GitHub login with no way to search -- unusable past a
 * dozen people, and blind to real names.
 */
export function Picker({
  options,
  onSelect,
  buttonLabel,
  emptyLabel,
  disabled = false,
  align = 'end',
  icon,
}: {
  options: PickerOption[];
  onSelect: (id: string) => void;
  buttonLabel: string;
  /** Shown instead of the list when there is nobody left to pick. */
  emptyLabel: string;
  disabled?: boolean;
  align?: 'start' | 'end';
  icon?: ReactNode;
}) {
  const t = useTranslations('Common');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q) || o.sublabel?.toLowerCase().includes(q));
  }, [options, query]);

  return (
    <Popover
      align={align}
      panelClassName="w-72"
      onOpenChange={(open) => {
        if (!open) {
          setQuery('');
          setActive(0);
        }
      }}
      trigger={(props) => (
        <button type="button" {...props} disabled={disabled} className="btn btn-sm btn-outline">
          {icon ?? (
            <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5" fill="none">
              <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          )}
          {buttonLabel}
        </button>
      )}
    >
      {(close) => {
        const pick = (id: string) => {
          onSelect(id);
          close();
        };
        if (options.length === 0) return <p className="px-2.5 py-2 text-sm text-ink-muted">{emptyLabel}</p>;
        return (
          <div className="flex flex-col gap-1">
            <input
              autoFocus
              value={query}
              placeholder={t('search')}
              aria-label={t('search')}
              className="input input-sm"
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActive((i) => Math.min(i + 1, filtered.length - 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActive((i) => Math.max(i - 1, 0));
                } else if (e.key === 'Enter') {
                  // Always swallowed: the panel renders inline, so inside a <form> an Enter with
                  // no match would otherwise submit that form (the create-project form does).
                  e.preventDefault();
                  if (filtered[active]) pick(filtered[active].id);
                }
              }}
            />
            <ul role="listbox" className="max-h-64 overflow-y-auto">
              {filtered.length === 0 && <li className="px-2.5 py-2 text-sm text-ink-muted">{t('noResults')}</li>}
              {filtered.map((option, index) => (
                <li key={option.id} role="option" aria-selected={index === active}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => pick(option.id)}
                    className={`flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left ${index === active ? 'bg-surface-2' : ''}`}
                  >
                    <Avatar text={option.label} size="sm" square={option.square} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm">{option.label}</span>
                      {option.sublabel && <span className="block truncate text-xs text-ink-faint">{option.sublabel}</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
      }}
    </Popover>
  );
}
