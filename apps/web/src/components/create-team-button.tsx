'use client';

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { createTeam } from '@/lib/actions/teams';
import { teamErrorText } from '@/lib/team-error-text';
import { Popover } from '@/components/ui/popover';

/** "New team" in the page header. Lands on the new team's page, because an empty team is only
    useful once it has members -- the next thing anyone does after creating one. */
export function CreateTeamButton() {
  const t = useTranslations('TeamsPage');
  const router = useRouter();
  const [name, setName] = useState('');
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

  return (
    <Popover
      panelClassName="w-80 p-3"
      onOpenChange={(open) => {
        if (!open) setError(null);
      }}
      trigger={(props) => (
        <button type="button" {...props} className="btn btn-primary">
          <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5" fill="none">
            <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          {t('newTeam')}
        </button>
      )}
    >
      {() => (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setError(null);
            startTransition(async () => {
              const result = await createTeam(name);
              if (!result.success) {
                setError(teamErrorText(result.error, errorLabels));
                return;
              }
              router.push(`/teams/${result.data.id}`);
            });
          }}
        >
          <input autoFocus required className="input" value={name} placeholder={t('createPlaceholder')} aria-label={t('createPlaceholder')} onChange={(e) => setName(e.target.value)} />
          {error && <p className="text-sm text-danger-text">{error}</p>}
          <p className="text-xs text-ink-faint">{t('createHint')}</p>
          <button type="submit" className="btn btn-primary" disabled={pending || !name.trim()}>
            {t('createButton')}
          </button>
        </form>
      )}
    </Popover>
  );
}
