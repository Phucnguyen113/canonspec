'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { RefKey, UiLocale } from '@screen-spec/shared';
import { getRefBacklinks, type BacklinkDTO } from '@/lib/actions/spec-refs';

/** "Được nhắc tới bởi (n)": the specs whose logic points at `refKey`. Loads when it mounts --
 * i.e. when an item panel opens -- because that is the one place curate needs the whole
 * project's graph, and the board re-renders after every action. Renders nothing at n = 0. */
export function SpecBacklinks({ refKey }: { refKey: RefKey }) {
  const t = useTranslations('SpecRefs');
  const locale = useLocale() as UiLocale;
  const [backlinks, setBacklinks] = useState<BacklinkDTO[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    getRefBacklinks(refKey, locale).then((result) => {
      if (!cancelled) setBacklinks(result.success ? result.data : []);
    });
    return () => {
      cancelled = true;
    };
  }, [refKey, locale]);

  if (!backlinks || backlinks.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold tracking-wide text-ink-faint uppercase">{t('backlinksTitle', { count: backlinks.length })}</h3>
      <ul className="flex flex-col gap-1.5">
        {backlinks.map((backlink) => (
          <BacklinkRow key={backlink.from.key} backlink={backlink} />
        ))}
      </ul>
    </section>
  );
}

export function BacklinkRow({ backlink }: { backlink: BacklinkDTO }) {
  const t = useTranslations('SpecRefs');
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-md border border-line px-2 py-1.5 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <a href={backlink.href} className="link font-medium">
          {backlink.from.label}
        </a>
        {backlink.consumers && (
          <button type="button" className="link text-xs" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {t('usedBy', { count: backlink.consumers.length })}
          </button>
        )}
      </div>
      {backlink.context && <p className="mt-0.5 text-xs text-ink-muted">“{backlink.context}”</p>}
      {open && backlink.consumers && (
        <ul className="mt-1 flex flex-col gap-0.5 pl-3 text-xs">
          {backlink.consumers.map((consumer) => (
            <li key={consumer.target.key}>
              <a href={consumer.href} className="link">
                {consumer.target.label}
              </a>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
