'use client';

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { saveFigmaToken, type SaveTokenState } from '@/lib/actions/figma-token';

const initialState: SaveTokenState = { status: 'idle' };

/**
 * The Figma connection as a status first and a form second. With a token saved it used to show
 * an empty password box and a "Replace token" button -- which read as "you still have to fill
 * this in". Now a saved token shows as Connected, and the box only opens when asked for.
 */
export function FigmaTokenForm({ hasToken }: { hasToken: boolean }) {
  const t = useTranslations('FigmaTokenPage');
  const [state, formAction, pending] = useActionState(saveFigmaToken, initialState);
  const connected = hasToken || state.status === 'success';
  const [editing, setEditing] = useState(!hasToken);

  return (
    <div className="card flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">{t('connectionTitle')}</p>
          <p className="mt-0.5 flex items-center gap-1.5 text-sm">
            <span aria-hidden className={`h-2 w-2 rounded-full ${connected ? 'bg-positive-text' : 'bg-ink-faint'}`} />
            <span className={connected ? 'text-positive-text' : 'text-ink-muted'}>{connected ? t('connected') : t('notConnected')}</span>
          </p>
        </div>
        {connected && !editing && (
          <button type="button" className="btn btn-sm btn-outline" onClick={() => setEditing(true)}>
            {t('replaceToggle')}
          </button>
        )}
      </div>

      {editing && (
        <form
          action={formAction}
          className="flex flex-col gap-3 border-t border-line pt-4"
        >
          <label className="field">
            {t('tokenLabel')}
            <input type="password" name="token" required autoFocus={hasToken} autoComplete="off" placeholder={t('tokenPlaceholder')} className="input font-mono" />
          </label>
          <div className="flex items-center gap-2">
            <button type="submit" disabled={pending} className="btn btn-primary">
              {pending ? t('saving') : connected ? t('replace') : t('save')}
            </button>
            {connected && (
              <button type="button" className="btn btn-ghost" onClick={() => setEditing(false)}>
                {t('cancel')}
              </button>
            )}
          </div>
          {state.status === 'error' && <p className="text-sm text-danger-text">{state.message}</p>}
          {state.status === 'success' && <p className="text-sm text-positive-text">{t('saved')}</p>}
        </form>
      )}
      <p className="text-xs text-ink-faint">{t('connectedHint')}</p>
    </div>
  );
}
