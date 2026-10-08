// The translation axis: of the items that exist to be translated, how many are.
//
// Split out of completeness.ts rather than returned beside it, so that a caller reaching for
// "how far along is this screen" has to say which question they mean. Nothing here knows about
// anchors or sections -- those are authoring debt, and mixing them in is what made the old
// single percentage unactionable for everyone who looked at it.
import { isWrittenIn, type CompletenessSpecInput } from './completeness';
import type { LocMap } from './loc-access';

export interface CoverageItemInput {
  node: { itemName: LocMap };
  spec: CompletenessSpecInput | null | undefined;
}

export interface LanguageCoverage {
  language: string;
  // Items written in the primary language -- the same denominator for every language, so two
  // languages' percentages are comparable.
  translatable: number;
  translated: number;
  percent: number; // 0-100 integer; 0 (not NaN) when translatable is 0
}

export interface TranslationCoverage {
  // Items nobody can translate yet because they are not written in the primary language. One
  // number for the whole screen, not one per language: it is authoring debt, and repeating it
  // under each language would report the same work several times over.
  notWritten: number;
  translatable: number;
  // Secondary languages only, in the project's configured order. The primary language is
  // omitted because it is 100% by the definition of the denominator -- a column that can only
  // ever read 100% tells a reader nothing.
  languages: LanguageCoverage[];
}

/**
 * The languages one item still needs, for a per-item badge.
 *
 * Beside the aggregate rather than inside the board that renders it: the rule for "this item
 * counts as translated" has to be the same one the screen-level percentage counts with, or a row
 * can show a language the number above it says is done.
 *
 * Empty when the item is not written in the primary language -- nothing is owed to a translator
 * for something nobody has written.
 */
export function untranslatedLanguages(
  item: CoverageItemInput,
  languages: readonly string[],
  primaryLanguage: string,
): string[] {
  if (!isWrittenIn(item.node, item.spec, primaryLanguage)) return [];
  return languages.filter((language) => language !== primaryLanguage && !isWrittenIn(item.node, item.spec, language));
}

export function translationCoverage(
  items: CoverageItemInput[],
  languages: readonly string[],
  primaryLanguage: string,
): TranslationCoverage {
  const written = items.filter((item) => isWrittenIn(item.node, item.spec, primaryLanguage));
  const translatable = written.length;

  return {
    notWritten: items.length - translatable,
    translatable,
    languages: languages
      .filter((language) => language !== primaryLanguage)
      .map((language) => {
        const translated = written.filter((item) => isWrittenIn(item.node, item.spec, language)).length;
        return { language, translatable, translated, percent: translatable === 0 ? 0 : Math.round((translated / translatable) * 100) };
      }),
  };
}
