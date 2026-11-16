// The closed list of languages spec content can be written in, and the rules a project's
// language configuration has to satisfy.
//
// Two things are deliberately NOT here. There is no BCP-47 parsing: admins pick from this list
// rather than typing, so a code is either one of these or a bug, and a parser would only invite
// free entry back in. And there is no normalization -- `zh-CN` and `zh-TW` stay distinct, as
// would `ja` and any future `ja-JP`. Folding two codes together would merge two separate
// content columns into one and silently lose whichever was written second.
//
// This is a `const` array rather than a DB enum, same posture as ROLES/ITEM_TYPES: adding a
// language stays a code change. The trade-off is stated in
// docs/adr/0002-hoan-thanh-bien-soan-tach-khoi-do-phu-dich.md -- a new language costs a deploy,
// and in exchange no project can invent a code nothing else in the system understands.

export interface SpecLanguageOption {
  code: string;
  // The language's own name, not its name in the reader's language. This is what a viewer's
  // language switcher shows, where the reader by definition may not read the surrounding
  // chrome's language.
  label: string;
}

export const SPEC_LANGUAGES = [
  { code: 'vi', label: 'Tiếng Việt' },
  { code: 'en', label: 'English' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'zh-CN', label: '简体中文' },
  { code: 'zh-TW', label: '繁體中文' },
  { code: 'th', label: 'ไทย' },
  { code: 'id', label: 'Bahasa Indonesia' },
  { code: 'fr', label: 'Français' },
  { code: 'de', label: 'Deutsch' },
  { code: 'es', label: 'Español' },
] as const satisfies readonly SpecLanguageOption[];

// Derived from the array rather than hand-written beside it, so the two can never drift --
// same construction as ROLES/Role in rbac.ts.
export type SpecLanguageCode = (typeof SPEC_LANGUAGES)[number]['code'];

// What every project existing before per-project languages is backfilled with: the three
// languages that used to be hardcoded everywhere. Keeping the old set (rather than trimming to
// just `vi`) means the migration takes nothing away from anyone.
export const DEFAULT_SPEC_LANGUAGES: readonly string[] = ['vi', 'en', 'ja'];
export const DEFAULT_PRIMARY_SPEC_LANGUAGE = 'vi';

// What a project created today starts with when its creator picks nothing (the web form offers a
// choice; MCP create_project and the CLI do not). Separate from DEFAULT_* above, which stays the
// legacy backfill and the database column default that existing rows and test fixtures rely on.
export const NEW_PROJECT_SPEC_LANGUAGES: readonly string[] = ['en'];
export const NEW_PROJECT_PRIMARY_SPEC_LANGUAGE = 'en';

// A type predicate, not a plain boolean, for the same reason isRole is one: `Project.languages`
// arrives from Prisma as bare `string[]`, and this is the boundary where it stops being bare.
export function isSpecLanguageCode(code: string): code is SpecLanguageCode {
  return SPEC_LANGUAGES.some((l) => l.code === code);
}

/**
 * The display name for a code. A project can hold a code a later release drops from the list,
 * so this falls back to the raw code rather than rendering nothing -- which also tells an admin
 * exactly which entry to remove.
 */
export function specLanguageLabel(code: string): string {
  return SPEC_LANGUAGES.find((l) => l.code === code)?.label ?? code;
}

export interface ProjectLanguageConfig {
  // Ordered: this drives the order of input fields, export columns and the viewer's switcher.
  languages: string[];
  primaryLanguage: string;
}

export type ProjectLanguageFailure =
  | { kind: 'empty' }
  | { kind: 'unknown-code'; code: string }
  | { kind: 'duplicate-code'; code: string }
  | { kind: 'primary-not-configured'; primaryLanguage: string };

export type ProjectLanguageValidation = { ok: true } | { ok: false; failure: ProjectLanguageFailure };

/**
 * Whole-configuration validation, shared by the settings form and the Server Action so the
 * button can never promise a save the server would refuse.
 *
 * Failures are structured rather than prose because the two callers phrase them differently:
 * the form renders them through next-intl in the admin's own language, the action returns the
 * plain-string `error` every other action in this app returns.
 *
 * "You cannot remove the primary language" is not a rule of its own -- it falls out of
 * `primary-not-configured`, so there is one place to get it right instead of two that can
 * disagree.
 */
export function validateProjectLanguages(input: ProjectLanguageConfig): ProjectLanguageValidation {
  const { languages, primaryLanguage } = input;

  if (languages.length === 0) {
    return { ok: false, failure: { kind: 'empty' } };
  }

  const seen = new Set<string>();
  for (const code of languages) {
    if (!isSpecLanguageCode(code)) {
      return { ok: false, failure: { kind: 'unknown-code', code } };
    }
    if (seen.has(code)) {
      return { ok: false, failure: { kind: 'duplicate-code', code } };
    }
    seen.add(code);
  }

  if (!isSpecLanguageCode(primaryLanguage)) {
    return { ok: false, failure: { kind: 'unknown-code', code: primaryLanguage } };
  }
  if (!seen.has(primaryLanguage)) {
    return { ok: false, failure: { kind: 'primary-not-configured', primaryLanguage } };
  }

  return { ok: true };
}
