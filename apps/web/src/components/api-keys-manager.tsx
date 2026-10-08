'use client';

import { useActionState, useState, useTransition } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { createApiKey, revokeApiKey, type ApiKeySummary, type CreateApiKeyState } from '@/lib/actions/api-keys';
import { formatDateTime } from '@/lib/format-date';

const INITIAL_CREATE_STATE: CreateApiKeyState = { status: 'idle' };

export function ApiKeysManager({ initialKeys }: { initialKeys: ApiKeySummary[] }) {
  const appLocale = useLocale();
  const t = useTranslations('ApiKeysPage');

  const [keys, setKeys] = useState(initialKeys);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [revokePending, startRevokeTransition] = useTransition();

  // Wraps the server action so the newly created key's metadata (never the plaintext) can
  // be prepended to the local list, and the plaintext -- returned exactly once -- can be
  // held in `revealedKey` for the one-time reveal panel below. Nothing here persists the
  // plaintext anywhere beyond this in-memory state, which clears on navigation/reload.
  const [createState, createAction, createPending] = useActionState(async (prevState: CreateApiKeyState, formData: FormData) => {
    const result = await createApiKey(prevState, formData);
    if (result.status === 'success') {
      const name = String(formData.get('name') ?? '').trim();
      setKeys((prev) => [{ id: result.id, name, createdAt: new Date().toISOString(), lastUsedAt: null, revokedAt: null }, ...prev]);
      setRevealedKey(result.plaintextKey);
      setCopied(false);
    }
    return result;
  }, INITIAL_CREATE_STATE);

  async function copyRevealedKey() {
    if (!revealedKey) return;
    await navigator.clipboard.writeText(revealedKey);
    setCopied(true);
  }

  function handleRevoke(key: ApiKeySummary) {
    if (!window.confirm(t('revokeConfirm', { name: key.name }))) return;

    setRevokeError(null);
    setBusyIds((prev) => new Set(prev).add(key.id));
    startRevokeTransition(async () => {
      const result = await revokeApiKey(key.id);
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(key.id);
        return next;
      });
      if (!result.success) {
        setRevokeError(result.error);
        return;
      }
      setKeys((prev) => prev.map((k) => (k.id === key.id ? { ...k, revokedAt: new Date().toISOString() } : k)));
    });
  }

  return (
    <div className="flex flex-col gap-6">
      {revealedKey && (
        <div className="card flex flex-col gap-3 border-accent bg-accent-soft p-4">
          <p className="text-sm font-medium text-accent-text">{t('revealHeading')}</p>
          <code className="break-all rounded-md border border-line-strong bg-surface px-3 py-2 font-mono text-sm">{revealedKey}</code>
          <p className="text-sm text-danger-text">{t('revealWarning')}</p>
          <div className="flex gap-2">
            <button type="button" onClick={copyRevealedKey} className="btn btn-outline self-start">
              {copied ? t('copiedButton') : t('copyButton')}
            </button>
            <button type="button" onClick={() => setRevealedKey(null)} className="btn btn-primary self-start">
              {t('doneButton')}
            </button>
          </div>
        </div>
      )}

      <form action={createAction} className="card flex flex-col gap-4 p-5">
        <p className="text-sm font-medium">{t('createHeading')}</p>
        <label className="field">
          {t('nameLabel')}
          <input type="text" name="name" required autoComplete="off" placeholder={t('namePlaceholder')} className="input" />
        </label>
        <button type="submit" disabled={createPending} className="btn btn-primary self-start">
          {createPending ? t('creating') : t('createButton')}
        </button>
        {createState.status === 'error' && <p className="text-sm text-danger-text">{createState.message}</p>}
      </form>

      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">{t('listHeading')}</p>
        {revokeError && <p className="text-sm text-danger-text">{revokeError}</p>}
        {keys.length === 0 ? (
          <p className="empty-state">{t('emptyList')}</p>
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs font-medium text-ink-muted">
                  <th className="px-3 py-2">{t('nameColumn')}</th>
                  <th className="px-3 py-2">{t('createdColumn')}</th>
                  <th className="px-3 py-2">{t('lastUsedColumn')}</th>
                  <th className="px-3 py-2">{t('statusColumn')}</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {keys.map((key) => (
                  <tr key={key.id}>
                    <td className="px-3 py-2">{key.name}</td>
                    <td className="px-3 py-2 text-ink-muted">{formatDateTime(key.createdAt, appLocale)}</td>
                    <td className="px-3 py-2 text-ink-muted">
                      {key.lastUsedAt ? formatDateTime(key.lastUsedAt, appLocale) : t('neverUsed')}
                    </td>
                    <td className="px-3 py-2">
                      <span className={key.revokedAt ? 'tag tag-neutral' : 'tag tag-positive'}>
                        {key.revokedAt ? t('statusRevoked') : t('statusActive')}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right">
                      {!key.revokedAt && (
                        <button
                          type="button"
                          disabled={busyIds.has(key.id) || revokePending}
                          onClick={() => handleRevoke(key)}
                          className="btn btn-danger btn-sm"
                        >
                          {t('revokeButton')}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
