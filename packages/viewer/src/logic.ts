import type { UiLocale, SpecBundle, SpecLogicItem } from '@canonspec/shared';

// Selection and labelling for the business-logic panel, kept out of the component so it is
// testable in this package's node environment -- packages/viewer has no DOM test harness and
// deliberately stays that way: its build output is inlined verbatim into every exported HTML
// artifact, so a devDependency added for testing is a devDependency added to that surface.
// The panel component holds only markup.

// Absent (not empty) is how buildBundle says "this screen has no business logic", so an
// undefined bundle.logic and an empty list must behave identically at every call site.
export function selectLogicItems(bundle: SpecBundle): SpecLogicItem[] {
  return (bundle.logic ?? []).slice().sort((a, b) => (a.ruleNumber ?? a.badge) - (b.ruleNumber ?? b.badge) || a.badge - b.badge);
}

// Rules read as `BR-n` (their own per-screen sequence), never `#n`: they are not ON the image, so a
// reader must not be sent hunting for one. `BL-badge` shows only for a rule stored without a
// number (created by an older build during a deploy or after a rollback, until
// scripts/backfill-rule-numbers.ts runs). An old exported file carries its old viewer, so it never
// reaches this code. The viewer never guesses a number at render time.
export function logicCodeLabel(item: SpecLogicItem): string {
  if (item.externalKey) return item.externalKey;
  return item.ruleNumber == null ? `BL-${item.badge}` : `BR-${item.ruleNumber}`;
}

// No cross-locale fallback, matching every other name in this viewer (explore.tsx and
// table.tsx both render `name[lang]` raw). A fallback here would be a lone special case that
// quietly mixes languages in a customer's artifact, and the earlier draft's last resort --
// the item's cuid -- put an internal id in front of a customer. A locale gap shows as a gap;
// the BR- code next to it still identifies the row.
export function logicItemName(item: SpecLogicItem, lang: string): string {
  return item.name[lang]?.trim() ?? '';
}

export function logicItemText(item: SpecLogicItem, lang: string): string {
  return item.logic[lang]?.trim() ?? '';
}
