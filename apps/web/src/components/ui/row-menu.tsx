'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Popover } from '@/components/ui/popover';

export type RowMenuItem = {
  label: string;
  onSelect: () => void;
  tone?: 'danger';
  /** When set, the item asks before it runs: the menu turns into "<title> [confirmLabel] [Cancel]".
      Every destructive row action goes through this -- removing a person from a project used to
      run on a single click with no way back. */
  confirm?: { title: string; confirmLabel: string };
  disabled?: boolean;
};

/**
 * The `⋯` menu at the end of a list row. Secondary and destructive actions live here instead of
 * as a row of always-visible buttons, so a list reads as a list rather than a wall of "Remove".
 */
export function RowMenu({
  items,
  label,
  disabled = false,
}: {
  /** Falsy entries are skipped, so callers can write `canManage && { … }` inline. */
  items: (RowMenuItem | false | null | undefined)[];
  label?: string;
  disabled?: boolean;
}) {
  const t = useTranslations('Common');
  const [confirming, setConfirming] = useState<RowMenuItem | null>(null);
  const visible = items.filter((item): item is RowMenuItem => Boolean(item));
  if (visible.length === 0) return null;

  return (
    <Popover
      panelClassName="w-60"
      onOpenChange={(open) => {
        if (!open) setConfirming(null);
      }}
      trigger={(props) => (
        <button
          type="button"
          {...props}
          disabled={disabled}
          aria-label={label ?? t('moreActions')}
          title={label ?? t('moreActions')}
          className="btn btn-sm btn-ghost h-8 w-8 p-0"
        >
          <svg viewBox="0 0 20 20" aria-hidden className="h-4 w-4" fill="currentColor">
            <circle cx="4.5" cy="10" r="1.5" />
            <circle cx="10" cy="10" r="1.5" />
            <circle cx="15.5" cy="10" r="1.5" />
          </svg>
        </button>
      )}
    >
      {(close) =>
        confirming ? (
          <div className="flex flex-col gap-3 p-2.5">
            <p className="text-sm leading-snug">{confirming.confirm!.title}</p>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirming(null)}>
                {t('cancel')}
              </button>
              <button
                type="button"
                autoFocus
                className={`btn btn-sm ${confirming.tone === 'danger' ? 'btn-danger-solid' : 'btn-primary'}`}
                onClick={() => {
                  confirming.onSelect();
                  close();
                }}
              >
                {confirming.confirm!.confirmLabel}
              </button>
            </div>
          </div>
        ) : (
          <ul role="menu" className="flex flex-col">
            {visible.map((item) => (
              <li key={item.label} role="none">
                <button
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  className={`w-full rounded-md px-2.5 py-1.5 text-left text-sm transition-colors duration-100 disabled:opacity-50 ${
                    item.tone === 'danger' ? 'text-danger-text hover:bg-danger-soft' : 'hover:bg-surface-2'
                  }`}
                  onClick={() => {
                    if (item.confirm) {
                      setConfirming(item);
                      return;
                    }
                    item.onSelect();
                    close();
                  }}
                >
                  {item.label}
                </button>
              </li>
            ))}
          </ul>
        )
      }
    </Popover>
  );
}
