// The Prisma half of the spec graph (2026-09-30-spec-references). packages/shared/spec-graph.ts
// does everything else. Two load shapes: the whole project (graph, backlinks, MCP) and a handful
// of targets by id (chip labels on page load, broken-ref checks after a write) -- the second
// never parses any logic and never reads rows it was not asked about.
import 'server-only';
import { prisma } from '@/lib/prisma';
import { toExportInclusionInput } from '@/lib/export/export-inclusion-input';
import {
  backlinksOf,
  buildSpecGraph,
  describeRefTargets,
  extractSpecRefs,
  parseRefKey,
  refKey,
  refKeysIn,
  type LocMap,
  type RefKey,
  type SpecBacklink,
  type SpecGraph,
  type SpecGraphInput,
  type SpecGraphNode,
  type SpecRefTarget,
} from '@screen-spec/shared';

const nodeSelect = {
  id: true,
  screenId: true,
  badgeNumber: true,
  ruleNumber: true,
  itemName: true,
  specScope: true,
  status: true,
  include: true,
  anchorStatus: true,
  bbox: true,
  designId: true,
  spec: { select: { logic: true, sharedSpecId: true } },
} as const;

type NodeRow = {
  id: string;
  screenId: string;
  badgeNumber: number;
  ruleNumber: number | null;
  itemName: unknown;
  specScope: string;
  status: string;
  include: boolean;
  anchorStatus: string;
  bbox: unknown;
  designId: string | null;
  spec: { logic: unknown; sharedSpecId: string | null } | null;
};

function toGraphNode(row: NodeRow, withLogic: boolean): SpecGraphNode {
  return {
    id: row.id,
    screenId: row.screenId,
    badge: row.badgeNumber,
    ruleNumber: row.ruleNumber,
    itemName: row.itemName as LocMap,
    specScope: row.specScope,
    itemStatus: row.status,
    inclusion: toExportInclusionInput(row),
    logic: withLogic && row.spec ? (row.spec.logic as LocMap) : null,
    sharedSpecId: row.spec?.sharedSpecId ?? null,
  };
}

function toGraphScreen(row: { id: string; screenId: string; name: string; status: string; _count: { designs: number } }) {
  return { id: row.id, code: row.screenId, name: row.name, status: row.status, hasDesign: row._count.designs > 0 };
}

const flowSelect = { id: true, code: true, name: true, purpose: true, steps: { select: { id: true, note: true } } } as const;

function toGraphFlow(row: { id: string; code: string; name: unknown; purpose: unknown; steps: { id: string; note: unknown }[] }) {
  return {
    id: row.id,
    code: row.code,
    name: row.name as LocMap,
    purpose: row.purpose as LocMap,
    steps: row.steps.map((s) => ({ id: s.id, note: s.note as LocMap })),
  };
}

function toGraphActor(row: { id: string; name: unknown }) {
  return { id: row.id, name: row.name as LocMap };
}

const screenSelect = { id: true, screenId: true, name: true, status: true, _count: { select: { designs: true } } } as const;

export async function loadSpecGraphInput(projectId: string): Promise<(SpecGraphInput & { primaryLanguage: string }) | null> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { languages: true, primaryLanguage: true } });
  if (!project) return null;
  const inProject = { screen: { projectId } };
  const [screens, sections, designs, nodes, sharedSpecs, flows, overview, actors] = await Promise.all([
    prisma.screen.findMany({ where: { projectId }, select: screenSelect }),
    prisma.section.findMany({ where: inProject, select: { id: true, screenId: true, code: true, name: true } }),
    prisma.design.findMany({ where: inProject, select: { id: true, screenId: true, label: true } }),
    prisma.node.findMany({ where: inProject, select: nodeSelect }),
    prisma.sharedSpec.findMany({ where: { projectId }, select: { id: true, code: true, name: true, logic: true } }),
    prisma.flow.findMany({ where: { projectId }, select: flowSelect }),
    prisma.projectOverview.findUnique({ where: { projectId }, select: { id: true, body: true } }),
    prisma.actor.findMany({ where: { overview: { projectId } }, select: { id: true, name: true } }),
  ]);
  return {
    languages: project.languages,
    primaryLanguage: project.primaryLanguage,
    screens: screens.map(toGraphScreen),
    sections: sections.map((s) => ({ id: s.id, screenId: s.screenId, code: s.code, name: s.name as LocMap })),
    designs,
    nodes: nodes.map((n) => toGraphNode(n, true)),
    sharedSpecs: sharedSpecs.map((s) => ({ id: s.id, code: s.code, name: s.name, logic: s.logic as LocMap })),
    flows: flows.map(toGraphFlow),
    overview: overview ? { id: overview.id, body: overview.body as LocMap } : null,
    actors: actors.map(toGraphActor),
  };
}

export async function loadProjectSpecGraph(
  projectId: string,
): Promise<{ graph: SpecGraph; input: SpecGraphInput; primaryLanguage: string } | null> {
  const input = await loadSpecGraphInput(projectId);
  if (!input) return null;
  return { graph: buildSpecGraph(input), input, primaryLanguage: input.primaryLanguage };
}

export async function loadRefTargets(projectId: string, keys: readonly RefKey[], language: string): Promise<Record<string, SpecRefTarget>> {
  if (keys.length === 0) return {};
  const ids: Record<string, string[]> = { node: [], screen: [], section: [], design: [], shared: [], flow: [], actor: [] };
  for (const key of keys) {
    const parsed = parseRefKey(key);
    if (parsed) ids[parsed.kind].push(parsed.id);
  }
  const inProject = { screen: { projectId } };
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { languages: true } });
  if (!project) return {};
  const [nodes, sections, designs, sharedSpecs, flows, actors] = await Promise.all([
    ids.node.length ? prisma.node.findMany({ where: { id: { in: ids.node }, ...inProject }, select: nodeSelect }) : [],
    ids.section.length
      ? prisma.section.findMany({ where: { id: { in: ids.section }, ...inProject }, select: { id: true, screenId: true, code: true, name: true } })
      : [],
    ids.design.length ? prisma.design.findMany({ where: { id: { in: ids.design }, ...inProject }, select: { id: true, screenId: true, label: true } }) : [],
    ids.shared.length
      ? prisma.sharedSpec.findMany({ where: { id: { in: ids.shared }, projectId }, select: { id: true, code: true, name: true, logic: true } })
      : [],
    ids.flow.length ? prisma.flow.findMany({ where: { id: { in: ids.flow }, projectId }, select: flowSelect }) : [],
    ids.actor.length ? prisma.actor.findMany({ where: { id: { in: ids.actor }, overview: { projectId } }, select: { id: true, name: true } }) : [],
  ]);
  const screenIds = [...new Set([...ids.screen, ...nodes.map((n) => n.screenId), ...sections.map((s) => s.screenId), ...designs.map((d) => d.screenId)])];
  const screens = screenIds.length ? await prisma.screen.findMany({ where: { id: { in: screenIds }, projectId }, select: screenSelect }) : [];
  const input: SpecGraphInput = {
    languages: project.languages,
    screens: screens.map(toGraphScreen),
    sections: sections.map((s) => ({ id: s.id, screenId: s.screenId, code: s.code, name: s.name as LocMap })),
    designs,
    nodes: nodes.map((n) => toGraphNode(n, false)),
    sharedSpecs: sharedSpecs.map((s) => ({ id: s.id, code: s.code, name: s.name, logic: s.logic as LocMap })),
    flows: flows.map(toGraphFlow),
    overview: null,
    actors: actors.map(toGraphActor),
  };
  return describeRefTargets(input, keys, language);
}

export async function findBrokenRefs(projectId: string, logic: LocMap): Promise<{ key: RefKey; label: string }[]> {
  const labels = new Map<RefKey, string>();
  for (const text of Object.values(logic)) {
    if (!text) continue;
    for (const ref of extractSpecRefs(text)) {
      const key = refKey(ref.kind, ref.id);
      if (!labels.has(key)) labels.set(key, ref.label);
    }
  }
  const found = await loadRefTargets(projectId, [...labels.keys()], 'vi');
  return [...labels].filter(([key]) => !found[key]).map(([key, label]) => ({ key, label }));
}

/** Refs pointing INTO `keys` from outside that set -- what a delete would turn into broken refs.
 * A ref from an item that is itself being deleted breaks nothing anyone will read. */
export async function loadIncomingRefs(projectId: string, keys: readonly RefKey[], language: string): Promise<SpecBacklink[]> {
  const loaded = await loadProjectSpecGraph(projectId);
  if (!loaded) return [];
  const deleted = new Set(keys);
  const edges = keys.flatMap((key) => loaded.graph.incoming(key)).filter((edge) => !deleted.has(edge.from));
  return backlinksOf(loaded.graph, edges, language);
}

export async function projectIdForRefKey(key: RefKey): Promise<string | null> {
  const parsed = parseRefKey(key);
  if (!parsed) return null;
  const { kind, id } = parsed;
  if (kind === 'shared') return (await prisma.sharedSpec.findUnique({ where: { id }, select: { projectId: true } }))?.projectId ?? null;
  if (kind === 'screen') return (await prisma.screen.findUnique({ where: { id }, select: { projectId: true } }))?.projectId ?? null;
  if (kind === 'flow') return (await prisma.flow.findUnique({ where: { id }, select: { projectId: true } }))?.projectId ?? null;
  if (kind === 'actor') {
    return (await prisma.actor.findUnique({ where: { id }, select: { overview: { select: { projectId: true } } } }))?.overview.projectId ?? null;
  }
  const viaScreen = { select: { screen: { select: { projectId: true } } } } as const;
  const row =
    kind === 'node'
      ? await prisma.node.findUnique({ where: { id }, ...viaScreen })
      : kind === 'section'
        ? await prisma.section.findUnique({ where: { id }, ...viaScreen })
        : await prisma.design.findUnique({ where: { id }, ...viaScreen });
  return row?.screen.projectId ?? null;
}

/** Broken (item, ref) pairs on one screen -- the review gate's warning count. */
export async function countBrokenRefsOnScreen(screenId: string): Promise<number> {
  const screen = await prisma.screen.findUnique({
    where: { id: screenId },
    select: { projectId: true, nodes: { where: { include: true }, select: { spec: { select: { logic: true } } } } },
  });
  if (!screen) return 0;
  const perNode = screen.nodes.map((node) => refKeysIn([(node.spec?.logic as LocMap | undefined) ?? null]));
  const found = await loadRefTargets(screen.projectId, [...new Set(perNode.flat())], 'vi');
  return perNode.flat().filter((key) => !found[key]).length;
}
