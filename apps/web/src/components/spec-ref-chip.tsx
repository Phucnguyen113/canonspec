'use client';

import { useTranslations } from 'next-intl';
import type { SpecRefKind } from '@screen-spec/shared';

// A glyph per kind so a screen ref and an item ref read differently at a glance; text-only so
// the chip adds no icon dependency (same reason the toolbar inlines Lucide paths).
const KIND_GLYPH: Record<SpecRefKind, string> = { node: '◎', screen: '▭', section: '§', design: '◧', shared: '⟲', flow: '⇢', actor: '☺' };

export function SpecRefChip({ kind, label, broken, href }: { kind: SpecRefKind; label: string; broken: boolean; href?: string }) {
  const t = useTranslations('SpecRefs');
  const className = `inline-flex max-w-full items-baseline gap-1 rounded border px-1 align-baseline text-[0.92em] leading-snug ${
    broken ? 'border-line text-ink-faint' : 'border-accent/40 bg-accent-soft text-accent-text'
  }`;
  const body = (
    <>
      <span aria-hidden="true">{KIND_GLYPH[kind]}</span>
      <span className={`truncate ${broken ? 'line-through' : ''}`}>{label}</span>
      {broken && <span className="text-[11px]">({t('deleted')})</span>}
    </>
  );
  if (broken || !href) {
    return (
      <span className={className} title={broken ? t('deletedHint') : label}>
        {body}
      </span>
    );
  }
  // A new tab: the chip usually sits inside an open editor, and following it in place would
  // throw away whatever the author has not saved yet.
  return (
    <a href={href} target="_blank" rel="noopener" title={label} className={`${className} hover:underline`}>
      {body}
    </a>
  );
}
