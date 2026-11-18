'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { updateAgentAnchorConfirm, updateAgentReopen } from '@/lib/actions/project-settings';
import { useToast } from '@/components/ui/toast';

/** The project switch for agents confirming anchors. Applies on click (no save bar): it is one
 * boolean, so the checkbox flips optimistically and reverts if the server refuses. */
export function ProjectAgentSettings({
  projectId,
  initial,
  reopen,
}: {
  projectId: string;
  initial: boolean;
  /** `initial` is the effective value; `local` means a local install, where it is always on. */
  reopen: { initial: boolean; local: boolean };
}) {
  const t = useTranslations('ProjectSettingsPage');
  const toast = useToast();
  const [allow, setAllow] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [allowReopen, setAllowReopen] = useState(reopen.initial);
  const [savingReopen, setSavingReopen] = useState(false);

  async function toggle(next: boolean) {
    const previous = allow;
    setAllow(next);
    setSaving(true);
    setError(null);
    const result = await updateAgentAnchorConfirm(projectId, next);
    setSaving(false);
    if (!result.success) {
      setAllow(previous);
      setError(result.code === 'not-found' ? t('errorNotFound') : result.error);
      return;
    }
    setAllow(result.data.allowAgentAnchorConfirm);
    toast(t('agentConfirmSaved'));
  }

  async function toggleReopen(next: boolean) {
    const previous = allowReopen;
    setAllowReopen(next);
    setSavingReopen(true);
    setError(null);
    const result = await updateAgentReopen(projectId, next);
    setSavingReopen(false);
    if (!result.success) {
      setAllowReopen(previous);
      setError(result.code === 'not-found' ? t('errorNotFound') : result.error);
      return;
    }
    setAllowReopen(result.data.allowAgentReopen);
    toast(t('agentReopenSaved'));
  }

  return (
    <div className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{t('agentConfirmTitle')}</h2>
      {error && <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-text">{error}</p>}
      <label className="flex max-w-2xl items-start gap-3 text-sm">
        <input type="checkbox" className="mt-1" checked={allow} disabled={saving} onChange={(e) => void toggle(e.target.checked)} />
        <span className="flex flex-col gap-1">
          <span className="font-medium">{t('agentConfirmLabel')}</span>
          <span className="text-ink-muted">{t('agentConfirmHint')}</span>
        </span>
      </label>
      <label id="agent-reopen" className="flex max-w-2xl scroll-mt-20 items-start gap-3 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={reopen.local || allowReopen}
          disabled={reopen.local || savingReopen}
          onChange={(e) => void toggleReopen(e.target.checked)}
        />
        <span className="flex flex-col gap-1">
          <span className="font-medium">{t('agentReopenLabel')}</span>
          <span className="text-ink-muted">{reopen.local ? t('agentReopenLocalHint') : t('agentReopenHint')}</span>
        </span>
      </label>
    </div>
  );
}
