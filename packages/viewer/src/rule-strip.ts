import type { SpecBundle } from '@screen-spec/shared';

// Pure decisions for the "Rules in view" strip; the component only measures and renders.

// RefKeys of the exported rules mentioned by the visible rows, deduped, ordered by rule number.
export function rulesInView(visibleNodeIds: readonly string[], bundle: SpecBundle): string[] {
  const outgoing = bundle.refs?.outgoing;
  if (!outgoing) return [];
  const numberByKey = new Map<string, number>();
  for (const item of bundle.logic ?? []) {
    if (item.ruleNumber != null) numberByKey.set(`node:${item.id}`, item.ruleNumber);
  }
  const found = new Set<string>();
  for (const id of visibleNodeIds) {
    for (const key of outgoing[`node:${id}`] ?? []) {
      if (bundle.refs?.targets[key]?.isRule && numberByKey.has(key)) found.add(key);
    }
  }
  return [...found].sort((a, b) => numberByKey.get(a)! - numberByKey.get(b)!);
}

export function stripOverflow<T>(items: readonly T[], maxVisible: number): { shown: T[]; hidden: number } {
  const n = Math.max(0, Math.min(maxVisible, items.length));
  return { shown: items.slice(0, n), hidden: items.length - n };
}

// How many chips to show so they (plus the "+n" button) stay within `lines` lines. `chipTops`
// and `moreTop` are offsetTop values measured with every chip and a probe "+n" rendered.
// Returns chipTops.length when everything fits.
export function fitCount(chipTops: readonly number[], moreTop: number | undefined, lines = 2): number {
  if (chipTops.length === 0) return 0;
  const tops = [...new Set(chipTops)].sort((a, b) => a - b);
  const limit = tops[lines - 1];
  const fits = tops.length < lines || (tops.length === lines && (moreTop === undefined || moreTop <= limit));
  if (fits) return chipTops.length;
  const onLines = chipTops.filter((t) => t <= (limit ?? Infinity)).length;
  return Math.max(1, onLines - 1);
}

// Which toggle the strip shows: "+n" when collapsed with chips hidden, "less" when expanded.
export function stripToggleState(o: { expanded: boolean; hidden: number; measured: boolean }): 'more' | 'less' | null {
  if (o.expanded) return 'less';
  return o.measured && o.hidden > 0 ? 'more' : null;
}
