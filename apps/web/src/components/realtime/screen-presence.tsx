'use client';

import { useTranslations } from 'next-intl';
import { avatarsForScreen } from '@/lib/realtime/client-logic';
import { initialOf } from '@/components/ui/person';
import { useRealtime } from './realtime-provider';

/** Up to three small avatars of the others on a screen, then `+n`; hover lists the names. Nobody (or realtime off) renders nothing. */
export function ScreenPresence({ screenId }: { screenId: string }) {
  const t = useTranslations('Realtime');
  const { projectScreens, selfUserId } = useRealtime();
  const { shown, more, rest } = avatarsForScreen(projectScreens, screenId, selfUserId);
  if (shown.length === 0) return null;
  const label = [...shown, ...rest].map((p) => p.name || t('someone')).join(', ');
  return (
    <span title={label} aria-label={label} role="img" className="relative z-10 flex shrink-0 items-center -space-x-1">
      {shown.map((p) => (
        <span
          key={p.userId}
          aria-hidden
          className="grid h-5 w-5 place-items-center rounded-full border-2 bg-surface text-[10px] font-semibold text-ink"
          style={{ borderColor: p.color }}
        >
          {initialOf(p.name || t('someone'))}
        </span>
      ))}
      {more > 0 && (
        <span aria-hidden className="grid h-5 min-w-5 place-items-center rounded-full border-2 border-line-strong bg-surface-2 px-1 text-[10px] font-semibold text-ink-muted">
          +{more}
        </span>
      )}
    </span>
  );
}
