'use client';

// The acks waiting for review on the project source page, with the buttons that mark them reviewed.
import { useState, useTransition } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { markSourceAcksReviewedAction } from '@/lib/actions/source-acks';
import { formatDateTime } from '@/lib/format-date';
import { ACK_IDS_MAX } from '@/lib/reading/ack-limit';
import type { SourceAckView } from '@/lib/reading/ack';

export function SourceAcksList({ projectId, acks, canEdit }: { projectId: string; acks: SourceAckView[]; canEdit: boolean }) {
  const t = useTranslations('SourcePage');
  const locale = useLocale();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const review = (ids: string[]) =>
    start(async () => {
      let message: string | null = null;
      for (let i = 0; i < ids.length && !message; i += ACK_IDS_MAX) {
        const result = await markSourceAcksReviewedAction(projectId, ids.slice(i, i + ACK_IDS_MAX));
        if ('error' in result) message = result.error;
      }
      setError(message);
    });

  if (!acks.length) return <p className="empty-state">{t('noAcks')}</p>;
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {canEdit && (
          <button type="button" className="btn btn-outline btn-sm" disabled={pending} onClick={() => review(acks.map((a) => a.id))}>
            {t('reviewAll')}
          </button>
        )}
        {error && (
          <span role="alert" className="text-sm text-danger-text">
            {error}
          </span>
        )}
      </div>
      <ul className="flex flex-col gap-2">
        {acks.map((a) => (
          <li key={a.id} className="card flex flex-col gap-1.5 p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="tag tag-neutral">{a.elementKind}</span>
              <span className="font-mono font-semibold break-all">{a.elementKey}</span>
              <span className="text-ink-faint">
                {t('piece')}: <span className="font-mono break-all">{a.pieceKey}</span>
              </span>
              {canEdit && (
                <button type="button" className="btn btn-ghost btn-sm ml-auto" disabled={pending} onClick={() => review([a.id])}>
                  {t('review')}
                </button>
              )}
            </div>
            <p className="whitespace-pre-wrap">{a.note}</p>
            <p className="text-xs text-ink-faint">
              {a.via === 'agent' ? t('viaAgent') : t('viaUi')}
              {a.actorName ? ` · ${a.actorName}` : ''} · {formatDateTime(a.createdAt, locale)}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
