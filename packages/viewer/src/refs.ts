import type { SpecBundle, SpecBundleBacklink, SpecBundleRefTarget, SpecRefKind } from '@screen-spec/shared';

// Everything the viewer decides about a tham chiếu spec, as pure functions -- this package has
// no DOM harness on purpose, so the components stay markup and the rules live here.

export function locPick(loc: Record<string, string | undefined>, lang: string): string {
  return loc[lang]?.trim() || Object.values(loc).find((v) => v?.trim())?.trim() || '';
}

export function refTargetOf(bundle: SpecBundle, kind: SpecRefKind, id: string): SpecBundleRefTarget | undefined {
  return bundle.refs?.targets[`${kind}:${id}`];
}

export function refChipLabel(target: SpecBundleRefTarget | undefined, fallback: string, lang: string, sharedRuleLabel: string): string {
  if (target?.kind === 'shared' && !locPick(target.label, lang)) return sharedRuleLabel;
  if (!target) return fallback;
  return locPick(target.label, lang) || fallback;
}

export function refChipParts(
  target: SpecBundleRefTarget | undefined,
  fallback: string,
  lang: string,
  showCodes: boolean,
  sharedRuleLabel: string,
): { name: string; tail?: string } {
  const named = target?.name ? locPick(target.name, lang) : '';
  if (!target || !named) return { name: refChipLabel(target, fallback, lang, sharedRuleLabel) };
  if (showCodes) return target.code ? { name: named, tail: target.code } : { name: named };
  return { name: target.screenName ? `${named} — ${target.screenName}` : named };
}

export type RefAction = { type: 'select'; nodeId: string } | { type: 'href'; href: string } | { type: 'popover' } | { type: 'none' };

export function refAction(target: SpecBundleRefTarget | undefined, id: string, currentScreenId: string): RefAction {
  if (!target || target.broken) return { type: 'none' };
  if (target.kind === 'shared') return target.sharedLogic ? { type: 'popover' } : { type: 'none' };
  if (target.kind === 'node' && target.exported && target.screenId === currentScreenId) return { type: 'select', nodeId: id };
  return target.href ? { type: 'href', href: target.href } : { type: 'none' };
}

export function backlinksFor(bundle: SpecBundle, key: string): SpecBundleBacklink[] {
  return bundle.refs?.incoming[key] ?? [];
}
