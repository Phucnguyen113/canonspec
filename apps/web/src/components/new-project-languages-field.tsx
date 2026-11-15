'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { SPEC_LANGUAGES, specLanguageLabel } from '@screen-spec/shared';
import { Picker } from '@/components/ui/picker';
import { addLanguage, initialNewProjectLanguages, makePrimary, removeLanguage } from '@/lib/new-project-languages';

/**
 * Spec languages for a project being created. Posts one hidden `languages` input per code, in
 * order, plus `primaryLanguage` (read by actions/projects.ts). Edits go through
 * lib/new-project-languages.ts, so the posted config is always valid.
 */
export function NewProjectLanguagesField() {
  const t = useTranslations('ProjectsPage');
  const [config, setConfig] = useState(initialNewProjectLanguages);
  const available = SPEC_LANGUAGES.filter((l) => !config.languages.includes(l.code));

  return (
    <fieldset className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <legend className="text-sm font-medium">{t('specLanguages')}</legend>
        <Picker
          buttonLabel={t('addSpecLanguage')}
          emptyLabel={t('allSpecLanguagesAdded')}
          options={available.map((l) => ({ id: l.code, label: l.label, sublabel: l.code, square: true }))}
          onSelect={(code) => setConfig((c) => addLanguage(c, code))}
        />
      </div>
      <ul className="flex flex-col gap-1">
        {config.languages.map((code) => {
          const isPrimary = code === config.primaryLanguage;
          const label = specLanguageLabel(code);
          return (
            <li key={code} className="flex items-center gap-2 rounded-md border border-line px-2 py-1 text-sm">
              <input type="hidden" name="languages" value={code} />
              <span className="min-w-0 flex-1 truncate">{label}</span>
              {isPrimary ? (
                <span className="tag tag-accent">{t('primaryLanguageTag')}</span>
              ) : (
                <>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfig((c) => makePrimary(c, code))}>
                    {t('makePrimaryLanguage')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost h-7 w-7 p-0"
                    aria-label={t('removeSpecLanguage', { language: label })}
                    title={t('removeSpecLanguage', { language: label })}
                    onClick={() => setConfig((c) => removeLanguage(c, code))}
                  >
                    <svg viewBox="0 0 16 16" aria-hidden className="h-3 w-3" fill="none">
                      <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                    </svg>
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>
      <input type="hidden" name="primaryLanguage" value={config.primaryLanguage} />
      <p className="text-xs text-ink-faint">{t('specLanguagesHint')}</p>
    </fieldset>
  );
}
