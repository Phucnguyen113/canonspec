// Duplicate-detection panel (Phase 6, 2026-08-29-shared-spec-reuse). Read-only: this module
// never writes anything, it only surfaces candidates for the panel's bulk-link actions
// (shared-spec-core.ts's createSharedSpecFromGroupCore / linkManyToSharedCore). Migration path
// for the hundreds of inline specs that predate SharedSpec -- without this, they'd all have to
// be linked by hand, one node at a time.
import 'server-only';
import { prisma } from '@/lib/prisma';
import { locHasText, normalizedLogicKey, type Loc } from '@canonspec/shared';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';

export interface DuplicateGroupMember {
  nodeId: string;
  nodeName: Loc;
  badgeNumber: number; // the number the item carries on its screen -- what a reader looks for there
  screenId: string;
  screenName: string;
  specScope: string;
  ruleNumber: number | null;
  externalKey?: string | null;
}

// `key` is only stable within a single findDuplicateSpecs() call -- callers should re-fetch
// before applying a bulk action rather than caching it, same posture as the edit dialog's own
// "this preview can go stale" note in shared-spec-core.ts.
export interface ContentDuplicateGroup {
  key: string;
  logic: Loc; // one member's actual (unnormalized) text -- what "create from this group" seeds
  members: DuplicateGroupMember[];
}

export interface ComponentSuggestion {
  figmaComponentId: string;
  sharedSpec: { id: string; code: string; name: string };
  candidateNodes: DuplicateGroupMember[];
}

export interface FindDuplicatesResult {
  contentGroups: ContentDuplicateGroup[];
  componentSuggestions: ComponentSuggestion[];
}

type QueriedNode = {
  id: string;
  itemName: unknown;
  badgeNumber: number;
  ruleNumber: number | null;
  externalKey: string | null;
  specScope: string;
  figmaComponentId: string | null;
  screen: { id: string; name: string };
  spec: { logic: unknown; sharedSpecId: string | null; sharedSpec: { id: string; code: string; name: string } | null } | null;
};

function toMember(node: QueriedNode): DuplicateGroupMember {
  return {
    nodeId: node.id,
    nodeName: node.itemName as unknown as Loc,
    badgeNumber: node.badgeNumber,
    screenId: node.screen.id,
    screenName: node.screen.name,
    specScope: node.specScope,
    ruleNumber: node.ruleNumber,
    externalKey: node.externalKey,
  };
}

/**
 * Two independent groupings over the same project, both read-only, both scoped by `include:
 * true` (same "excluded items never count" posture as screenCompleteness -- a node the author
 * has already excluded shouldn't seed a bulk-link suggestion):
 *
 * 1. `contentGroups` -- unlinked specs whose `logic` matches after normalization (>=2 members).
 * 2. `componentSuggestions` -- nodes sharing a `figmaComponentId` where >=1 sibling is already
 *    linked to a SharedSpec; the candidates are that component's OTHER, still-unlinked nodes.
 *    If a component's siblings are split across >1 distinct SharedSpec (rare, e.g. two people
 *    linked different subsets independently), this emits one suggestion per distinct target --
 *    each still only offering the unlinked candidates, never a node already linked elsewhere.
 */
export async function findDuplicateSpecs(projectId: string): Promise<FindDuplicatesResult> {
  const nodes = await prisma.node.findMany({
    where: { screen: { projectId }, include: true },
    select: {
      id: true,
      itemName: true,
      badgeNumber: true,
      ruleNumber: true,
      externalKey: true,
      specScope: true,
      figmaComponentId: true,
      screen: { select: { id: true, name: true } },
      spec: { select: { logic: true, sharedSpecId: true, sharedSpec: { select: { id: true, code: true, name: true } } } },
    },
  });

  // Groups are offered for promotion into a spec dùng chung, and that write requires text in
  // the primary language. Grouping on a looser bar than the one the write enforces would list
  // groups whose Promote button fails on click, from a card with no per-language editor to fix
  // them in -- a dead end with nothing on screen explaining it.
  const primaryLanguage = await primaryLanguageFor(prisma, { projectId });

  const byKey = new Map<string, { logic: Loc; members: DuplicateGroupMember[] }>();
  for (const node of nodes) {
    if (!node.spec || node.spec.sharedSpecId) continue;
    const logic = node.spec.logic as unknown as Loc;
    if (!locHasText(logic, primaryLanguage)) continue;
    const key = normalizedLogicKey(logic, primaryLanguage);
    const entry = byKey.get(key);
    if (entry) entry.members.push(toMember(node));
    else byKey.set(key, { logic, members: [toMember(node)] });
  }
  const contentGroups: ContentDuplicateGroup[] = [...byKey.entries()]
    .map(([key, { logic, members }]) => ({ key, logic, members }))
    .filter((g) => g.members.length >= 2)
    .sort((a, b) => b.members.length - a.members.length);

  const byComponent = new Map<string, QueriedNode[]>();
  for (const node of nodes) {
    if (!node.figmaComponentId) continue;
    const group = byComponent.get(node.figmaComponentId);
    if (group) group.push(node);
    else byComponent.set(node.figmaComponentId, [node]);
  }

  const componentSuggestions: ComponentSuggestion[] = [];
  for (const [figmaComponentId, group] of byComponent) {
    const linkedTargets = new Map<string, { id: string; code: string; name: string }>();
    for (const node of group) {
      if (node.spec?.sharedSpecId && node.spec.sharedSpec) linkedTargets.set(node.spec.sharedSpecId, node.spec.sharedSpec);
    }
    if (linkedTargets.size === 0) continue;
    const candidateNodes = group.filter((n) => !n.spec?.sharedSpecId).map(toMember);
    if (candidateNodes.length === 0) continue;
    for (const sharedSpec of linkedTargets.values()) {
      componentSuggestions.push({ figmaComponentId, sharedSpec, candidateNodes });
    }
  }

  return { contentGroups, componentSuggestions };
}
