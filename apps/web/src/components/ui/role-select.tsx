'use client';

import { useTranslations } from 'next-intl';
import { Popover } from '@/components/ui/popover';

export type RoleKey = 'editor' | 'reviewer' | 'maintainer';

/**
 * Roles as one compact control: the trigger names what the row holds ("Editor, Reviewer" or
 * "View only"), the panel lists each role with what it allows. The old rows repeated the full
 * description ("Editor — writes specs, imports designs, submits for review") beside a checkbox
 * on every single line, which is most of why the settings page was unreadable.
 *
 * Roles combine, so each option toggles independently and saves as it is clicked.
 */
export function RoleSelect({
  roles,
  available,
  onChange,
  disabled = false,
}: {
  roles: readonly string[];
  available: readonly RoleKey[];
  onChange: (next: RoleKey[]) => void;
  disabled?: boolean;
}) {
  const t = useTranslations('Roles');
  const held = available.filter((r) => roles.includes(r));
  const summary = held.length === 0 ? t('viewerOnly') : held.map((r) => t(r)).join(', ');

  return (
    <Popover
      panelClassName="w-80"
      trigger={(props) => (
        <button
          type="button"
          {...props}
          disabled={disabled}
          aria-label={`${t('pickerLabel')}: ${summary}`}
          className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-sm transition-colors duration-150 hover:border-line-strong hover:bg-surface-2 disabled:opacity-50"
        >
          <span className={`truncate ${held.length === 0 ? 'text-ink-muted' : ''}`}>{summary}</span>
          <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5 shrink-0 text-ink-faint" fill="none">
            <path d="m4.5 6.5 3.5 3.5 3.5-3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      )}
    >
      {() => (
        <div className="flex flex-col">
          <div className="flex items-start gap-2.5 rounded-md px-2.5 py-2 opacity-70">
            <input type="checkbox" checked disabled className="mt-0.5" aria-label={t('viewer')} />
            <span>
              <span className="block text-sm font-medium">{t('viewer')}</span>
              <span className="block text-xs text-ink-muted">{t('viewerDesc')}</span>
            </span>
          </div>
          {available.map((role) => {
            const checked = roles.includes(role);
            return (
              <label key={role} className="flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 hover:bg-surface-2">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => onChange(checked ? held.filter((r) => r !== role) : available.filter((r) => r === role || held.includes(r)))}
                />
                <span>
                  <span className="block text-sm font-medium">{t(role)}</span>
                  <span className="block text-xs text-ink-muted">{t(`${role}Desc`)}</span>
                </span>
              </label>
            );
          })}
        </div>
      )}
    </Popover>
  );
}
