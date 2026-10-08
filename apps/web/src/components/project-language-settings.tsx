'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  SPEC_LANGUAGES,
  specLanguageLabel,
  validateProjectLanguages,
  type ProjectLanguageConfig,
  type ProjectLanguageFailure,
} from '@screen-spec/shared';
import { useRouter } from '@/i18n/navigation';
import { previewPrimaryLanguageChange, updateProjectLanguages, type PrimaryLanguageImpact } from '@/lib/actions/project-settings';
import { Picker } from '@/components/ui/picker';
import { RowMenu } from '@/components/ui/row-menu';
import { useToast } from '@/components/ui/toast';

function sameConfig(a: ProjectLanguageConfig, b: ProjectLanguageConfig): boolean {
  return a.primaryLanguage === b.primaryLanguage && a.languages.length === b.languages.length && a.languages.every((c, i) => c === b.languages[i]);
}

/** Editing which languages a project's spec content is written in.
 *
 * Unlike the access list, this is a draft with an explicit Save: reordering and swapping the
 * primary language are several moves that only make sense together, and changing the primary
 * re-scores every screen. The save bar appears only while there is something unsaved.
 *
 * The rules are enforced by making them unreachable rather than by validating after the fact:
 * the add picker only offers languages not already configured (so no duplicate), and Remove is
 * absent on the primary language (so the list can never empty out or lose its primary).
 * `validateProjectLanguages` still runs before the save as a backstop -- it is the same function
 * the action re-checks with, so the button can never promise a save the server would refuse. */
export function ProjectLanguageSettings({ projectId, initial }: { projectId: string; initial: ProjectLanguageConfig }) {
  const t = useTranslations('ProjectSettingsPage');
  const router = useRouter();
  const toast = useToast();
  const [saved, setSaved] = useState<ProjectLanguageConfig>(initial);
  const [draft, setDraft] = useState<ProjectLanguageConfig>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingPrimary, setPendingPrimary] = useState<string | null>(null);
  const [impact, setImpact] = useState<PrimaryLanguageImpact | null>(null);

  const failureMessage = (failure: ProjectLanguageFailure): string => {
    switch (failure.kind) {
      case 'empty':
        return t('errorEmpty');
      case 'unknown-code':
        return t('errorUnknownCode', { code: failure.code });
      case 'duplicate-code':
        return t('errorDuplicateCode', { code: failure.code });
      case 'primary-not-configured':
        return t('errorPrimaryNotConfigured', { code: failure.primaryLanguage });
    }
  };

  async function proposePrimary(language: string) {
    setPendingPrimary(language);
    setImpact(null);
    setError(null);
    const result = await previewPrimaryLanguageChange(projectId, language);
    if (!result.success) {
      setPendingPrimary(null);
      setError(result.error);
      return;
    }
    setImpact(result.data);
  }

  const available = SPEC_LANGUAGES.filter((l) => !draft.languages.includes(l.code));
  const dirty = !sameConfig(draft, saved);
  const validation = validateProjectLanguages(draft);

  function move(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= draft.languages.length) return;
    const next = [...draft.languages];
    [next[index], next[target]] = [next[target], next[index]];
    setDraft({ ...draft, languages: next });
  }

  async function save() {
    setSaving(true);
    setError(null);
    const result = await updateProjectLanguages(projectId, draft, saved);
    setSaving(false);
    if (!result.success) {
      const localized = result.code === 'conflict' ? t('errorConflict') : result.code === 'not-found' ? t('errorNotFound') : null;
      setError(localized ?? result.error);
      return;
    }
    setSaved(result.data);
    setDraft(result.data);
    toast(t('languagesSaved'));
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-4">
      {error && <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-text">{error}</p>}
      {!validation.ok && <p className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-text">{failureMessage(validation.failure)}</p>}

      {pendingPrimary && (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-warning-soft p-4 text-sm">
          <p className="font-medium text-warning-text">{t('primaryChangeTitle')}</p>
          {impact ? (
            <>
              <p className="text-ink">
                {t('primaryChangeBody', {
                  from: specLanguageLabel(impact.currentPrimary),
                  to: specLanguageLabel(impact.proposedPrimary),
                  screens: impact.screensAffected,
                  before: impact.currentPercent,
                  after: impact.proposedPercent,
                })}
              </p>
              {impact.approvedScreensAffected > 0 && <p className="text-ink">{t('primaryChangeApprovedNote', { approved: impact.approvedScreensAffected })}</p>}
              <div className="mt-1 flex gap-2">
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    setDraft({ ...draft, primaryLanguage: pendingPrimary });
                    setPendingPrimary(null);
                    setImpact(null);
                  }}
                >
                  {t('primaryChangeConfirm')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => {
                    setPendingPrimary(null);
                    setImpact(null);
                  }}
                >
                  {t('primaryChangeCancel')}
                </button>
              </div>
            </>
          ) : (
            <p className="text-ink-muted">{t('primaryChangeChecking')}</p>
          )}
        </div>
      )}

      <div>
        <div className="section-head">
          <h2 className="text-base font-semibold">
            {t('tabLanguages')} <span className="font-normal text-ink-faint tabular-nums">{draft.languages.length}</span>
          </h2>
          <Picker
            buttonLabel={t('addLanguage')}
            emptyLabel={t('allAdded')}
            options={available.map((l) => ({ id: l.code, label: l.label, sublabel: l.code, square: true }))}
            onSelect={(code) => setDraft({ ...draft, languages: [...draft.languages, code] })}
          />
        </div>
        <ol className="list">
          {draft.languages.map((code, index) => {
            const isPrimary = code === draft.primaryLanguage;
            return (
              <li key={code} className="list-row">
                <span className="w-5 text-right text-sm text-ink-faint tabular-nums">{index + 1}</span>
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="truncate text-sm font-medium">{specLanguageLabel(code)}</span>
                  <span className="font-mono text-xs text-ink-faint">{code}</span>
                  {isPrimary && <span className="tag tag-accent">{t('primaryTag')}</span>}
                </div>
                <div className="flex items-center">
                  <button type="button" className="btn btn-sm btn-ghost h-8 w-8 p-0" aria-label={t('moveUp')} title={t('moveUp')} disabled={index === 0} onClick={() => move(index, -1)}>
                    <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5" fill="none">
                      <path d="M8 12.5v-9M4.5 7 8 3.5 11.5 7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost h-8 w-8 p-0"
                    aria-label={t('moveDown')}
                    title={t('moveDown')}
                    disabled={index === draft.languages.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden className="h-3.5 w-3.5" fill="none">
                      <path d="M8 3.5v9M4.5 9 8 12.5 11.5 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                  <RowMenu
                    items={[
                      !isPrimary && { label: t('makePrimary'), onSelect: () => void proposePrimary(code) },
                      !isPrimary && { label: t('removeLanguage'), tone: 'danger', onSelect: () => setDraft({ ...draft, languages: draft.languages.filter((c) => c !== code) }) },
                    ]}
                  />
                  {/* Keeps the column aligned on the primary row, which has no menu. */}
                  {isPrimary && <span aria-hidden className="h-8 w-8" title={t('removePrimaryHint')} />}
                </div>
              </li>
            );
          })}
        </ol>
        <p className="mt-2 text-xs text-ink-faint">{t('removeKeepsContentHint')}</p>
      </div>

      {dirty && (
        <div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-3 shadow-pop">
          <span className="text-sm text-ink-muted">{t('unsavedHint')}</span>
          <div className="flex gap-2">
            <button type="button" className="btn btn-sm btn-ghost" disabled={saving} onClick={() => setDraft(saved)}>
              {t('discardChanges')}
            </button>
            <button type="button" className="btn btn-sm btn-primary" disabled={!validation.ok || saving} onClick={save}>
              {saving ? t('saving') : t('save')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
