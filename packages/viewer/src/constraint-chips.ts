import type { ItemType, SpecDetail } from '@canonspec/shared';
import type { ViewerLabels } from './i18n';

export interface ConstraintChip {
  // Stable within one list, so it can be used directly as a render key.
  key: string;
  text: string;
  // Drawn in the accent colour. Only `required: true` earns it -- a row where every chip is
  // emphasised is a row where nothing is.
  emphasis?: boolean;
}

/**
 * The constraint chips for one spec item, in reading order.
 *
 * A chip is emitted ONLY when its source field holds a value. That is the whole mechanism
 * behind the layout change: Min/Max/Default are empty on nearly every real row, and as
 * columns they took space on all of them. As chips they take space on exactly the rows that
 * have something to say.
 *
 * `required` is the one exception -- both of its values produce a chip. This text is read by
 * a customer, so "no chip" must never be the thing that means "not required".
 */
export function buildConstraintChips(
  itemType: ItemType,
  // Only the constraint fields: Table's cards pass a card's `detail`, which carries no logic.
  spec: Pick<SpecDetail, 'required' | 'min' | 'max' | 'default' | 'formatPlaceholder'> | undefined,
  t: ViewerLabels,
): ConstraintChip[] {
  // The type always shows: it comes off the design, not off the spec, so it is known even
  // for a node nobody has specced. Everything below needs an authored spec.
  const chips: ConstraintChip[] = [{ key: 'type', text: itemType }];
  if (!spec) return chips;

  chips.push(
    spec.required
      ? { key: 'required', text: t.requiredLabel, emphasis: true }
      : { key: 'required', text: t.notRequired },
  );
  if (spec.min || spec.max) {
    chips.push({ key: 'range', text: t.constraintRange(spec.min, spec.max) });
  }
  if (spec.default) {
    chips.push({ key: 'default', text: `${t.defaultLabel}: ${spec.default}` });
  }
  // Verbatim, with no label: the authored value is already self-describing ("jpg, png ≤2MB",
  // "YYYY/MM/DD"), and prefixing it with "Format/Placeholder:" doubles the chip's width to
  // add nothing.
  if (spec.formatPlaceholder) {
    chips.push({ key: 'format', text: spec.formatPlaceholder });
  }
  return chips;
}
