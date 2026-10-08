import type { UiLocale, SpecBundle, SpecLogicItem } from '@screen-spec/shared';

// Selection and labelling for the business-logic panel, kept out of the component so it is
// testable in this package's node environment -- packages/viewer has no DOM test harness and
// deliberately stays that way: its build output is inlined verbatim into every exported HTML
// artifact, so a devDependency added for testing is a devDependency added to that surface.
// The panel component holds only markup.

// Absent (not empty) is how buildBundle says "this screen has no business logic", so an
// undefined bundle.logic and an empty list must behave identically at every call site.
export function selectLogicItems(bundle: SpecBundle): SpecLogicItem[] {
  return (bundle.logic ?? []).slice().sort((a, b) => a.badge - b.badge);
}

// `BL-` rather than `#`: these numbers share the screen-wide sequence with the on-image
// badges but are not ON the image, so a reader must never be sent hunting for one. The
// numbers are also non-contiguous by design (converting an item leaves its number where it
// was, which is what keeps references in already-shipped exports and comments valid).
export function logicBadgeLabel(badge: number): string {
  return `BL-${badge}`;
}

// No cross-locale fallback, matching every other name in this viewer (explore.tsx and
// table.tsx both render `name[lang]` raw). A fallback here would be a lone special case that
// quietly mixes languages in a customer's artifact, and the earlier draft's last resort --
// the item's cuid -- put an internal id in front of a customer. A locale gap shows as a gap;
// the BL- badge next to it still identifies the row.
export function logicItemName(item: SpecLogicItem, lang: string): string {
  return item.name[lang]?.trim() ?? '';
}

export function logicItemText(item: SpecLogicItem, lang: string): string {
  return item.logic[lang]?.trim() ?? '';
}
