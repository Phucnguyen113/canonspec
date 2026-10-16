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
