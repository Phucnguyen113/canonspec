'use client';

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { deleteTeam, renameTeam } from '@/lib/actions/teams';
import { teamErrorText } from '@/lib/team-error-text';
import { RowMenu } from '@/components/ui/row-menu';
import { useToast } from '@/components/ui/toast';

/** The team page title. For an admin the name edits in place (pencil, Enter to save, Escape to
    cancel) and the `⋯` menu holds Delete behind a confirmation; everyone else sees a plain title. */
export function TeamHeader({ teamId, name: initialName, summary, isAdmin }: { teamId: string; name: string; summary: string; isAdmin: boolean }) {
  const t = useTranslations('TeamPage');
  const tc = useTranslations('Common');
  const router = useRouter();
  const toast = useToast();
  const [name, setName] = useState(initialName);
  const [draft, setDraft] = useState(initialName);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const errorLabels = {
    errorNameRequired: t('errorNameRequired'),
    errorNameTaken: t('errorNameTaken'),
    errorUnknownUser: t('errorUnknownUser'),
    errorLeadRemoval: t('errorLeadRemoval'),
    errorNotFound: t('errorNotFound'),
    errorForbidden: t('errorForbidden'),
  };

  function save() {
    if (draft.trim() === name) {
      setEditing(false);
      return;
    }
    setError(null);
    startTransition(async () => {
      const result = await renameTeam(teamId, draft);
      if (!result.success) {
        setError(teamErrorText(result.error, errorLabels));
        return;
      }
      setName(result.data.name);
      setEditing(false);
      toast(t('renamed'));
      router.refresh();
    });
  }

  function remove() {
    startTransition(async () => {
      const result = await deleteTeam(teamId);
      if (!result.success) {
        toast(teamErrorText(result.error, errorLabels), { tone: 'error' });
        return;
      }
      toast(t('deleted', { name }));
      router.push('/teams');
    });
  }

  return (
    <div className="page-header">
      <div className="min-w-0">
        {editing ? (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <input
              className="input w-80 max-w-full text-lg font-semibold"
              aria-label={t('renameLabel')}
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setDraft(name);
                  setError(null);
                  setEditing(false);
                }
              }}
            />
            <button type="submit" className="btn btn-sm btn-primary" disabled={pending || !draft.trim()}>
              {tc('save')}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={pending}
              onClick={() => {
                setDraft(name);
                setError(null);
                setEditing(false);
              }}
            >
              {tc('cancel')}
            </button>
          </form>
        ) : (
          <div className="group flex items-center gap-2">
            <h1 className="truncate text-2xl font-extrabold sm:text-3xl">{name}</h1>
            {isAdmin && (
              <button
                type="button"
                className="btn btn-sm btn-ghost h-8 w-8 p-0 opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
                aria-label={t('rename')}
                title={t('rename')}
                onClick={() => {
                  setDraft(name);
                  setEditing(true);
                }}
              >
                <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5" fill="none">
                  <path d="M10.5 3.5l2 2L6 12H4v-2l6.5-6.5Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </div>
        )}
        {error && <p className="mt-1.5 text-sm text-danger-text">{error}</p>}
        <p className="mt-1.5 text-sm text-ink-muted">{summary}</p>
      </div>
      {isAdmin && (
        <RowMenu
          disabled={pending}
          items={[{ label: t('deleteTeam'), tone: 'danger', confirm: { title: t('deleteConfirm', { name }), confirmLabel: t('deleteTeam') }, onSelect: remove }]}
        />
      )}
    </div>
  );
}
