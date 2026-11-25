// The project's spec languages, as the settings page and the `set_project_languages` MCP tool
// change them. Validation is shared (validateProjectLanguages); this turns its structured failure
// into the plain sentence both return.
import { validateProjectLanguages, type ProjectLanguageConfig } from '@canonspec/shared';

export function describeProjectLanguagesFailure(config: ProjectLanguageConfig): string | null {
  const result = validateProjectLanguages(config);
  if (result.ok) return null;
  switch (result.failure.kind) {
    case 'empty':
      return 'A project must keep at least its primary language.';
    case 'unknown-code':
      return `Not a selectable language: "${result.failure.code}".`;
    case 'duplicate-code':
      return `Language listed twice: "${result.failure.code}".`;
    case 'primary-not-configured':
      return `Change the primary language before removing "${result.failure.primaryLanguage}".`;
  }
}
