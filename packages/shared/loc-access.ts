// Reading multilingual spec content when the set of languages is a per-project decision rather
// than the vi/en/ja constant `Loc` was built around.
//
// This is the expand half of widening `Loc`: these functions take `LocMap`, today's total `Loc`
// is assignable to it unchanged, and call sites move over one at a time while the old type
// still exists. Nothing here knows which languages a project configured -- that arrives as a
// parameter, from `Project.languages`.

// Deliberately a bare string index rather than `Partial<Record<SpecLanguageCode, string>>`.
// Two reasons, both about codes this build does not recognise: a project can still hold a code
// a later release dropped from SPEC_LANGUAGES, and removing a language leaves its key behind on
// purpose. Narrowing the key type would make both of those unreadable -- which is exactly the
// content this design promises not to lose.
export type LocMap = Record<string, string | undefined>;

/**
 * The text stored for one language, verbatim, or `null` when there is none.
 *
 * Absent key, empty string and whitespace-only all collapse to `null` on purpose. They are
 * three ways the same nothing gets stored -- an untouched form field, a language the project
 * only just added, a language it removed -- and every caller that has ever distinguished them
 * has done so by accident.
 *
 * Verbatim means untrimmed: trimming is how emptiness is judged here, not how content is
 * handed back. Display surfaces want `resolveForAuthoring`, which does trim.
 */
export function locText(loc: LocMap, language: string): string | null {
  const value = loc[language];
  return value != null && value.trim() !== '' ? value : null;
}

/**
 * Text in `language`, else the first language with any text (key order). Empty string when the
 * value holds no text at all. For labels that must never come out blank just because one
 * language is unwritten.
 */
export function locTextOrAny(loc: LocMap, language: string): string {
  const preferred = locText(loc, language);
  if (preferred !== null) return preferred;
  for (const value of Object.values(loc)) if (value != null && value.trim() !== '') return value;
  return '';
}

export function locHasText(loc: LocMap, language: string): boolean {
  return locText(loc, language) !== null;
}

/**
 * Every language this value actually holds text for, in stored key order.
 *
 * Needed because "which languages are in this blob" and "which languages does the project ask
 * for" are different questions, and history has to answer the first: a revision diff runs over
 * the union of keys present on either side, so removing a language from a project never
 * rewrites what its past revisions show.
 */
export function writtenLanguages(loc: LocMap): string[] {
  return Object.keys(loc).filter((language) => locHasText(loc, language));
}

/**
 * Which of `languages` have nothing written, in the order given.
 *
 * Keys outside `languages` are ignored rather than counted either way: an extra key is exactly
 * what removing a language leaves behind, and the project has stopped asking about it.
 */
export function missingLanguages(loc: LocMap, languages: readonly string[]): string[] {
  return languages.filter((language) => !locHasText(loc, language));
}

/**
 * Whether every configured language has text.
 *
 * NOT "is this item finished" -- that is *hoàn thành biên soạn*, which asks only about the
 * primary language (CONTEXT.md, and ADR 0002 rejects making secondary languages block). This
 * is the stricter bar that a couple of specific callers still want: agents creating content
 * over MCP, which must not leave half-translated rows behind. Naming it after completeness
 * would re-introduce the exact conflation the two-axis split exists to remove.
 *
 * It has no callers in the app: every authoring surface that once demanded all three languages
 * now asks only for the primary one, so those rules were deleted rather than unified. What is
 * left for this is the MCP create path, which must not let an agent leave half-translated rows
 * behind -- that is where it gets used, and the reason it is not deleted meanwhile.
 */
export function hasEveryLanguage(loc: LocMap, languages: readonly string[]): boolean {
  return missingLanguages(loc, languages).length === 0;
}

/**
 * What an authoring surface should show for one language.
 *
 * A union rather than a string because the three cases must be rendered differently and the
 * type is what forces a caller to notice: `fallback` has to carry a visible label, or a reader
 * sees the primary language's text under another language's heading and takes it for a
 * translation. Only that branch carries `language`, because it is the only one where which
 * language is being shown is news. `empty` is deliberately not a placeholder string -- the
 * caller owns how "not written yet" looks, and a function that never returns empty invites
 * rendering prose that looks like content.
 *
 * Export and the viewer must NOT use this: a customer's file falls back to nothing, which is
 * why the viewer indexes the language directly and shows a gap.
 */
export type AuthoringText =
  | { kind: 'written'; text: string }
  | { kind: 'fallback'; text: string; language: string }
  | { kind: 'empty' };

/**
 * Falls back only as far as the primary language, never through the rest of the set.
 *
 * This drops the vi -> en -> ja chain `resolveLoc` walks, deliberately: a reader asking for
 * Korean and getting Japanese -- because Japanese happened to be filled in -- cannot tell which
 * language they are actually looking at, and with per-project languages there is no meaningful
 * order to walk anyway.
 *
 * So this does NOT retire `resolveLoc`. The agent-facing renderers keep it: an agent reading a
 * spec wants whatever text exists more than it wants to know which language produced it, and
 * it gets `localeUsed` to say so. Both functions outlive the widening of `Loc`.
 */
export function resolveForAuthoring(loc: LocMap, requested: string, primaryLanguage: string): AuthoringText {
  const requestedText = locText(loc, requested);
  if (requestedText !== null) return { kind: 'written', text: requestedText.trim() };

  const primaryText = locText(loc, primaryLanguage);
  if (primaryText !== null) return { kind: 'fallback', text: primaryText.trim(), language: primaryLanguage };

  return { kind: 'empty' };
}

/**
 * Apply a patch that only speaks about some languages, leaving the rest untouched.
 *
 * A form renders one field per language the project currently configures, so a submitted value
 * is silent about any language the project has dropped. Writing it wholesale would delete that
 * text on the next edit of any item -- the opposite of what "removing a language keeps the
 * content" is supposed to mean, and invisible until someone re-adds the language and finds it
 * gone. Merging is what makes the promise hold on the write path rather than only on the read
 * path.
 */
export function mergeLoc(current: LocMap | null | undefined, patch: LocMap): LocMap {
  return { ...(current ?? {}), ...patch };
}

/** Trim every language's text, leaving the key set alone. */
export function trimLoc(loc: LocMap): LocMap {
  return Object.fromEntries(Object.entries(loc).map(([language, text]) => [language, (text ?? '').trim()]));
}
