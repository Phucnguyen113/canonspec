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

export type FollowAction = { type: 'select'; nodeId: string } | { type: 'href'; href: string } | { type: 'none' };
export type RefAction = FollowAction | { type: 'peek'; follow: FollowAction };

function followOf(target: SpecBundleRefTarget, id: string, currentScreenId: string): FollowAction {
  if (target.kind === 'node' && target.exported && target.screenId === currentScreenId) return { type: 'select', nodeId: id };
  if (target.kind === 'shared') return { type: 'none' };
  return target.href ? { type: 'href', href: target.href } : { type: 'none' };
}

export function refAction(target: SpecBundleRefTarget | undefined, id: string, currentScreenId: string): RefAction {
  if (!target || target.broken) return { type: 'none' };
  const follow = followOf(target, id, currentScreenId);
  if (target.kind === 'shared') return target.sharedLogic ? { type: 'peek', follow } : { type: 'none' };
  return target.peek ? { type: 'peek', follow } : follow;
}

// How deep peeks may nest. A peek body (hover popover or expanded block) renders its text with
// chips at depth 1, and at depth >= MAX_PEEK_DEPTH a chip is plain: its peek degrades to the
// follow action. Without this cap a self-reference (A mentions A) or a cycle (A <-> B) renders
// popover inside popover until the stack overflows.
export const MAX_PEEK_DEPTH = 1;

export function actionAtDepth(action: RefAction, depth: number): RefAction {
  return action.type === 'peek' && depth >= MAX_PEEK_DEPTH ? action.follow : action;
}

// The text a peek shows: a node's rule text, or a shared spec's logic.
export function peekLoc(target: SpecBundleRefTarget | undefined): Record<string, string | undefined> | undefined {
  return target?.kind === 'shared' ? target.sharedLogic : target?.peek;
}

export function backlinksFor(bundle: SpecBundle, key: string): SpecBundleBacklink[] {
  return bundle.refs?.incoming[key] ?? [];
}
