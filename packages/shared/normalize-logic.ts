// Pure normalization for grouping `Spec.logic` by content (Phase 6, 2026-08-29-shared-spec-reuse
// duplicate-detection panel). Lives here, not in apps/web, so the DB query and its test use the
// exact same definition -- two normalizers that drift would group specs the query and the test
// disagree about, i.e. phantom groups. Deliberately exact-match only (trim + collapse whitespace),
// no fuzzy matching: this feeds a bulk link action that touches many nodes at once, and a wrong
// group there is real authored content getting silently overwritten.
import type { LocMap } from './loc-access';

export function normalizeLogicText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

// Empty in every language it holds -- these would otherwise form one giant meaningless group
// (every not-yet-written spec looks identical to every other one).
export function isEmptyLoc(loc: LocMap): boolean {
  return Object.values(loc).every((text) => !normalizeLogicText(text ?? ''));
}

/**
 * Fold text for substring searching: lowercase and strip Vietnamese diacritics, so "Màn hình" is
 * findable by typing "man hinh". NFD splits an accented vowel into base + combining mark, which
 * the range below removes; `đ` needs its own replacement because it is a distinct Latin letter,
 * not a `d` with a mark, so NFD leaves it untouched.
 *
 * Here rather than beside any one list filter: every list in this app is searched by Vietnamese
 * text, and two filters that folded differently would disagree about what "man hinh" matches.
 */
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/đ/g, 'd');
}

/**
 * Stable string key for grouping: two values with the same key are the same group. Not meant for
 * display -- callers keep one member's actual (unnormalized) value around for that.
 *
 * Keyed on the primary language alone. Duplication is a fact about the content someone wrote,
 * and a translation is derived from it -- so two items saying the same thing in the primary
 * language are the same rule whether or not their translations have caught up. Keying on all
 * three languages, as this did, meant the commonest real case (one language behind) silently
 * failed to group, and there was nothing on screen to explain why.
 */
export function normalizedLogicKey(loc: LocMap, primaryLanguage: string): string {
  return normalizeLogicText(loc[primaryLanguage] ?? '');
}
