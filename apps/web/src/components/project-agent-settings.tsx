'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { updateAgentAnchorConfirm } from '@/lib/actions/project-settings';
import { useToast } from '@/components/ui/toast';

/** The project switch for agents confirming anchors. Applies on click (no save bar): it is one
 * boolean, so the checkbox flips optimistically and reverts if the server refuses. */
export function ProjectAgentSettings({ projectId, initial }: { projectId: string; initial: boolean }) {
  const t = useTranslations('ProjectSettingsPage');
  const toast = useToast();
  const [allow, setAllow] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    </div>
  );
}
