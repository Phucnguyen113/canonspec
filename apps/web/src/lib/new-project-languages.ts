// State transitions for the create-project language field. Every transition that would leave an
// invalid config (empty list, primary missing, unknown or duplicate code) returns the input
// unchanged, so whatever the form posts already passes validateProjectLanguages.
import { NEW_PROJECT_PRIMARY_SPEC_LANGUAGE, NEW_PROJECT_SPEC_LANGUAGES, isSpecLanguageCode, type ProjectLanguageConfig } from '@screen-spec/shared';

export function initialNewProjectLanguages(): ProjectLanguageConfig {
  return { languages: [...NEW_PROJECT_SPEC_LANGUAGES], primaryLanguage: NEW_PROJECT_PRIMARY_SPEC_LANGUAGE };
}

export function addLanguage(config: ProjectLanguageConfig, code: string): ProjectLanguageConfig {
  if (!isSpecLanguageCode(code) || config.languages.includes(code)) return config;
  return { ...config, languages: [...config.languages, code] };
}

export function removeLanguage(config: ProjectLanguageConfig, code: string): ProjectLanguageConfig {
  if (code === config.primaryLanguage || !config.languages.includes(code)) return config;
  return { ...config, languages: config.languages.filter((c) => c !== code) };
}

export function makePrimary(config: ProjectLanguageConfig, code: string): ProjectLanguageConfig {
  if (!config.languages.includes(code)) return config;
  return { ...config, primaryLanguage: code };
}
