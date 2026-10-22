'use client';

import { useTranslations } from 'next-intl';
import type { RealtimeStatus } from './realtime-provider';

/** Live-connection state next to the presence avatars. Realtime off (no URL) renders nothing. */
export function ConnectionDot({ status }: { status: RealtimeStatus }) {
  const t = useTranslations('Realtime');
  if (status === 'off') return null;
  if (status === 'online') {
    return <span role="status" title={t('online')} aria-label={t('online')} className="h-2 w-2 shrink-0 rounded-full bg-positive-text" />;
  }
  return (
    <span role="status" className="inline-flex shrink-0 items-center gap-1.5 text-xs text-ink-faint">
      <span aria-hidden className="h-2 w-2 rounded-full bg-ink-faint" />
      {t('reconnecting')}
    </span>
  );
}
