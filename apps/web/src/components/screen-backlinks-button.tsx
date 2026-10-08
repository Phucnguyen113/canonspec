'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { UiLocale } from '@screen-spec/shared';
import { getRefBacklinks, type BacklinkDTO } from '@/lib/actions/spec-refs';
import { BacklinkRow } from '@/components/spec-backlinks';

/** Refs to the screen itself or to one of its sections/designs -- targets with no item panel of
 * their own. Loads on first open, not on page load. */
export function ScreenBacklinksButton({ screenId }: { screenId: string }) {
  const t = useTranslations('SpecRefs');
  const locale = useLocale() as UiLocale;
  const [open, setOpen] = useState(false);
  const [backlinks, setBacklinks] = useState<BacklinkDTO[] | null>(null);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next && backlinks === null) {
      const result = await getRefBacklinks(`screen:${screenId}`, locale);
      setBacklinks(result.success ? result.data : []);
    }
  }

  return (
    <div className="relative">
      <button type="button" onClick={toggle} aria-expanded={open} className="btn btn-outline btn-sm">
        {t('screenBacklinksButton')}
        {backlinks !== null && ` (${backlinks.length})`}
      </button>
      {open && backlinks !== null && (
        <div className="absolute right-0 z-30 mt-1 w-[min(28rem,90vw)] rounded-md border border-line bg-surface p-2 shadow-pop">
          {backlinks.length === 0 ? (
            <p className="text-sm text-ink-faint">{t('screenBacklinksEmpty')}</p>
          ) : (
            <ul className="flex max-h-80 flex-col gap-1.5 overflow-y-auto">
              {backlinks.map((backlink) => (
                <BacklinkRow key={`${backlink.from.key}>${backlink.context}`} backlink={backlink} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
