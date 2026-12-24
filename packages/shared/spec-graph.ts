// The spec graph (2026-09-30-spec-references). Derived, never stored: every call rebuilds it
// from the content of one project, so it cannot disagree with that content. The same posture as
// search-spec.ts -- apps/web loads a project's rows, this file does everything else, DB-free.
//
// Edge sources are exactly two: every Spec.logic and every SharedSpec.logic. A consumer of a
// shared spec is NOT parsed -- its logic is a fan-out copy of the CS (ADR-0001), so parsing it
// would multiply every CS ref by the consumer count. It contributes one `consumes` edge instead.
// No structural edges (item ∈ screen/section/design): the hierarchy is already in the data;
// the graph holds only what people wrote.
import { itemCodeLabel, parseRuleCodeQuery } from './item-code';
import { isExportedItem, type ExportInclusionInput } from './export-inclusion';
import type { LocMap } from './loc-access';
import { normalizeSearchText } from './normalize-logic';
import { parseSpecMarkdown, type SpecMdBlock, type SpecMdInline, type SpecMdList } from './spec-markdown';
import { parseRefKey, refKey, type RefKey, type SpecRefKind } from './spec-ref';

export const REF_CONTEXT_CHARS = 160;
// How far before the ref a windowed context starts, so the reader sees what leads into it.
const CONTEXT_LEAD = 60;

// ---- extraction --------------------------------------------------------------------------

export interface ExtractedSpecRef {
  kind: SpecRefKind;
  id: string;
  label: string;
  context: string;
}

interface FlatBlock {
  text: string;
  refs: { kind: SpecRefKind; id: string; label: string; at: number }[];
}

// Goes through the parser, not a regex, so exactly what renders as a chip becomes an edge: a
// ref-looking string inside a code span stays code, an unknown kind stays text.
function flatten(nodes: SpecMdInline[], sink: FlatBlock): void {
  for (const n of nodes) {
    if (n.t === 'text' || n.t === 'code') sink.text += n.v;
    else if (n.t === 'br') sink.text += ' ';
    else if (n.t !== 'ref') flatten(n.c, sink);
    else {
      sink.refs.push({ kind: n.kind, id: n.id, label: n.label, at: sink.text.length });
      sink.text += `@${n.label}`;
    }
  }
}

function contextWindow(text: string, at: number): string {
  const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
  if (text.length <= REF_CONTEXT_CHARS) return tidy(text);
  const start = Math.max(0, at - CONTEXT_LEAD);
  const end = Math.min(text.length, start + REF_CONTEXT_CHARS);
  return `${start > 0 ? '…' : ''}${tidy(text.slice(start, end))}${end < text.length ? '…' : ''}`;
}

export function extractSpecRefs(markdown: string): ExtractedSpecRef[] {
  const out: ExtractedSpecRef[] = [];
  const emit = (sink: FlatBlock) => {
    for (const ref of sink.refs) out.push({ kind: ref.kind, id: ref.id, label: ref.label, context: contextWindow(sink.text, ref.at) });
  };
  const visit = (content: SpecMdInline[]) => {
    const sink: FlatBlock = { text: '', refs: [] };
    flatten(content, sink);
    emit(sink);
  };
  // A table ref is quoted with its whole row: one cell alone rarely says what the ref is about.
  const visitRow = (cells: SpecMdInline[][]) => {
    const row: FlatBlock = { text: '', refs: [] };
    for (const content of cells) {
      if (content.length === 0) continue;
      if (row.text) row.text += ' · ';
      flatten(content, row);
    }
    emit(row);
  };
  const visitList = (list: SpecMdList) => {
    for (const item of list.items) {
      visit(item.c);
      if (item.sub) visitList(item.sub);
    }
  };
  const visitBlock = (block: SpecMdBlock) => {
    if (block.t === 'p' || block.t === 'h') visit(block.c);
    else if (block.t === 'table') [block.head, ...block.rows].forEach(visitRow);
    else if (block.t === 'quote') block.c.forEach(visitBlock);
    // A code block, like a code span, holds no refs.
    else if (block.t !== 'code') visitList(block);
  };
  parseSpecMarkdown(markdown, { tables: true }).forEach(visitBlock);
  return out;
}

/** Every distinct ref key in the given Loc values, in first-seen order. Pure, so the curate
 * board can recompute which of an item's refs are broken as the author edits. */
export function refKeysIn(logics: readonly (LocMap | null | undefined)[]): RefKey[] {
  const keys = new Set<RefKey>();
  for (const logic of logics) {
    if (!logic) continue;
    for (const text of Object.values(logic)) {
      if (!text) continue;
      for (const ref of extractSpecRefs(text)) keys.add(refKey(ref.kind, ref.id));
    }
  }
  return [...keys];
}

// ---- input / output shapes ---------------------------------------------------------------

export interface SpecGraphScreen {
  id: string;
  code: string;
  name: string;
  status: string;
}

export interface SpecGraphSection {
  id: string;
  screenId: string;
  code: string;
  name: LocMap;
}

export interface SpecGraphDesign {
  id: string;
  screenId: string;
  label: string;
}

export interface SpecGraphNode {
  id: string;
  screenId: string;
  badge: number;
  ruleNumber: number | null;
  externalKey?: string | null;
  itemName: LocMap;
  specScope: string;
  itemStatus: string;
  inclusion: ExportInclusionInput;
  logic: LocMap | null;
  sharedSpecId: string | null;
}

export interface SpecGraphSharedSpec {
  id: string;
  code: string;
  name: string;
  logic: LocMap;
}

export interface SpecGraphFlow {
  id: string;
  code: string;
  name: LocMap;
  purpose: LocMap;
  steps: { id: string; note: LocMap }[];
}

export interface SpecGraphActor {
  id: string;
  name: LocMap;
}

export interface SpecGraphInput {
  // The project's spec languages in configured order: context order and label fallback order.
  languages: readonly string[];
  screens: SpecGraphScreen[];
  sections: SpecGraphSection[];
  designs: SpecGraphDesign[];
  nodes: SpecGraphNode[];
  sharedSpecs: SpecGraphSharedSpec[];
  flows: SpecGraphFlow[];
  // Carried so the input type is stable, but its body is not a graph source yet.
  overview: { id: string; body: LocMap } | null;
  actors: SpecGraphActor[];
}

/** Everything a surface needs to show a target: a label, where it lives, whether a reader of
 * the export can see it. `prefix` + `name` are kept apart so the editor can re-label a target in
 * each language tab (formatRefTargetLabel) from one server round trip. Plain data: it crosses
 * the Server Action boundary. */
export interface SpecRefTarget {
  key: RefKey;
  kind: SpecRefKind;
  id: string;
  prefix: string;
  name: LocMap | string;
  label: string;
  screenId?: string;
  screenCode?: string;
  screenName?: string;
  screenStatus?: string;
  badge?: number;
  ruleNumber?: number | null;
  externalKey?: string | null;
  specScope?: string;
  itemStatus?: string;
  include?: boolean;
  // A node: the export rule passes AND its screen has a design. A screen/section/design: the
  // screen has a design. A shared spec: never -- it has no page of its own in the viewer.
  exported: boolean;
}

export interface SpecEdge {
  from: RefKey;
  to: RefKey;
  via: 'mention' | 'consumes';
  languages: string[];
  context: { language: string; text: string }[];
  broken: boolean;
  fallbackLabel: string;
}

export interface NeighborEdge extends SpecEdge {
  depth: 1 | 2;
  direction: 'out' | 'in';
}

export interface SpecGraph {
  edges: SpecEdge[];
  languages: readonly string[];
  outgoing(key: RefKey): SpecEdge[];
  incoming(key: RefKey): SpecEdge[];
  incomingToScreen(screenId: string): SpecEdge[];
  neighbors(key: RefKey, opts: { depth: 1 | 2; direction: 'out' | 'in' | 'both' }): NeighborEdge[];
  describe(key: RefKey, language: string): SpecRefTarget | null;
  logicOf(key: RefKey): LocMap | null;
}

// ---- labels ------------------------------------------------------------------------------

function resolveName(loc: LocMap, language: string, languages: readonly string[]): string {
  const requested = loc[language]?.trim();
  if (requested) return requested;
  for (const fallback of languages) {
    const text = loc[fallback]?.trim();
    if (text) return text;
  }
  for (const value of Object.values(loc)) {
    const text = value?.trim();
    if (text) return text;
  }
  return '(untitled)';
}

export function formatRefTargetLabel(
  target: Pick<SpecRefTarget, 'prefix' | 'name'>,
  language: string,
  languages: readonly string[],
): string {
  const name = typeof target.name === 'string' ? target.name : resolveName(target.name, language, languages);
  // Name first: a reader scans for the name, the code is a tail. The code hugs the "·" on purpose.
  return target.prefix ? `${name} ·${target.prefix}` : name;
}

// ---- index -------------------------------------------------------------------------------

interface TargetIndex {
  screens: Map<string, SpecGraphScreen>;
  sections: Map<string, SpecGraphSection>;
  designs: Map<string, SpecGraphDesign>;
  nodes: Map<string, SpecGraphNode>;
  shared: Map<string, SpecGraphSharedSpec>;
  flow: Map<string, SpecGraphFlow>;
  actor: Map<string, SpecGraphActor>;
}

function indexInput(input: SpecGraphInput): TargetIndex {
  return {
    screens: new Map(input.screens.map((s) => [s.id, s])),
    sections: new Map(input.sections.map((s) => [s.id, s])),
    designs: new Map(input.designs.map((d) => [d.id, d])),
    nodes: new Map(input.nodes.map((n) => [n.id, n])),
    shared: new Map(input.sharedSpecs.map((s) => [s.id, s])),
    flow: new Map(input.flows.map((f) => [f.id, f])),
    actor: new Map(input.actors.map((a) => [a.id, a])),
  };
}

function screenFields(screen: SpecGraphScreen) {
  return { screenId: screen.id, screenCode: screen.code, screenName: screen.name, screenStatus: screen.status };
}

function describeIn(index: TargetIndex, languages: readonly string[], key: RefKey, language: string): SpecRefTarget | null {
  const parsed = parseRefKey(key);
  if (!parsed) return null;
  const { kind, id } = parsed;
  const finish = (partial: Omit<SpecRefTarget, 'key' | 'kind' | 'id' | 'label'>): SpecRefTarget => {
    const target = { key, kind, id, label: '', ...partial };
    return { ...target, label: formatRefTargetLabel(target, language, languages) };
  };

  if (kind === 'node') {
    const node = index.nodes.get(id);
    const screen = node && index.screens.get(node.screenId);
    if (!node || !screen) return null;
    const badge = itemCodeLabel({ specScope: node.specScope, badge: node.badge, ruleNumber: node.ruleNumber, externalKey: node.externalKey });
    return finish({
      prefix: `${screen.code} · ${badge}`,
      name: node.itemName,
      ...screenFields(screen),
      badge: node.badge,
      ruleNumber: node.ruleNumber,
      externalKey: node.externalKey,
      specScope: node.specScope,
      itemStatus: node.itemStatus,
      include: node.inclusion.include,
      // Every screen is exported, design or not; the item's own rule decides the rest.
      exported: isExportedItem(node.inclusion),
    });
  }
  if (kind === 'screen') {
    const screen = index.screens.get(id);
    return screen ? finish({ prefix: screen.code, name: screen.name, ...screenFields(screen), exported: true }) : null;
  }
  if (kind === 'section') {
    const section = index.sections.get(id);
    const screen = section && index.screens.get(section.screenId);
    if (!section || !screen) return null;
    return finish({ prefix: `${screen.code} · ${section.code}`, name: section.name, ...screenFields(screen), exported: true });
  }
  if (kind === 'design') {
    const design = index.designs.get(id);
    const screen = design && index.screens.get(design.screenId);
    if (!design || !screen) return null;
    return finish({ prefix: screen.code, name: design.label, ...screenFields(screen), exported: true });
  }
  if (kind === 'flow') {
    const flow = index.flow.get(id);
    return flow ? finish({ prefix: flow.code, name: flow.name, exported: true }) : null;
  }
  if (kind === 'actor') {
    const actor = index.actor.get(id);
    return actor ? finish({ prefix: '', name: actor.name, exported: true }) : null;
  }
  const shared = index.shared.get(id);
  return shared ? finish({ prefix: shared.code, name: shared.name, exported: false }) : null;
}

function exists(index: TargetIndex, kind: SpecRefKind, id: string): boolean {
  if (kind === 'node') return index.nodes.has(id);
  if (kind === 'screen') return index.screens.has(id);
  if (kind === 'section') return index.sections.has(id);
  if (kind === 'design') return index.designs.has(id);
  if (kind === 'flow') return index.flow.has(id);
  if (kind === 'actor') return index.actor.has(id);
  return index.shared.has(id);
}

function orderedLanguages(loc: LocMap, languages: readonly string[]): string[] {
  const keys = Object.keys(loc);
  return [...languages.filter((l) => keys.includes(l)), ...keys.filter((l) => !languages.includes(l))];
}

// ---- graph -------------------------------------------------------------------------------

export function buildSpecGraph(input: SpecGraphInput): SpecGraph {
  const index = indexInput(input);
  const byId = new Map<string, SpecEdge>();

  const collect = (from: RefKey, logic: LocMap) => {
    for (const language of orderedLanguages(logic, input.languages)) {
      const text = logic[language];
      if (!text) continue;
      for (const ref of extractSpecRefs(text)) {
        const to = refKey(ref.kind, ref.id);
        if (to === from) continue;
        const id = `${from}>${to}>mention`;
        let edge = byId.get(id);
        if (!edge) {
          edge = { from, to, via: 'mention', languages: [], context: [], broken: !exists(index, ref.kind, ref.id), fallbackLabel: ref.label };
          byId.set(id, edge);
        }
        // One context per language: the first sentence it appears in reads as "why".
        if (!edge.languages.includes(language)) {
          edge.languages.push(language);
          edge.context.push({ language, text: ref.context });
        }
      }
    }
  };

  for (const node of input.nodes) {
    const from = refKey('node', node.id);
    if (node.sharedSpecId) {
      const to = refKey('shared', node.sharedSpecId);
      byId.set(`${from}>${to}>consumes`, {
        from,
        to,
        via: 'consumes',
        languages: [],
        context: [],
        broken: !index.shared.has(node.sharedSpecId),
        fallbackLabel: '',
      });
      continue;
    }
    if (node.logic) collect(from, node.logic);
  }
  for (const shared of input.sharedSpecs) collect(refKey('shared', shared.id), shared.logic);
  // A step's edges belong to its flow, so a backlink reads "FL-01 Order". Overview body refs
  // render but are not graph sources until the overview becomes a ref kind.
  for (const flow of input.flows) {
    const from = refKey('flow', flow.id);
    collect(from, flow.purpose);
    for (const step of flow.steps) collect(from, step.note);
  }

  const edges = [...byId.values()];
  const outgoingMap = new Map<RefKey, SpecEdge[]>();
  const incomingMap = new Map<RefKey, SpecEdge[]>();
  const push = (map: Map<RefKey, SpecEdge[]>, key: RefKey, edge: SpecEdge) => {
    const list = map.get(key);
    if (list) list.push(edge);
    else map.set(key, [edge]);
  };
  for (const edge of edges) {
    push(outgoingMap, edge.from, edge);
    push(incomingMap, edge.to, edge);
  }
  const outgoing = (key: RefKey) => outgoingMap.get(key) ?? [];
  const incoming = (key: RefKey) => incomingMap.get(key) ?? [];

  return {
    edges,
    languages: input.languages,
    outgoing,
    incoming,
    incomingToScreen(screenId) {
      const keys: RefKey[] = [
        refKey('screen', screenId),
        ...input.sections.filter((s) => s.screenId === screenId).map((s) => refKey('section', s.id)),
        ...input.designs.filter((d) => d.screenId === screenId).map((d) => refKey('design', d.id)),
      ];
      return keys.flatMap(incoming);
    },
    neighbors(start, { depth, direction }) {
      const result: NeighborEdge[] = [];
      const seenEdges = new Set<string>();
      const visited = new Set<RefKey>([start]);
      let frontier: RefKey[] = [start];
      for (let d = 1 as 1 | 2; d <= depth; d = (d + 1) as 1 | 2) {
        const next: RefKey[] = [];
        const take = (edge: SpecEdge, dir: 'out' | 'in', other: RefKey) => {
          const id = `${edge.from}>${edge.to}>${edge.via}`;
          if (seenEdges.has(id)) return;
          seenEdges.add(id);
          result.push({ ...edge, depth: d, direction: dir });
          if (!visited.has(other)) {
            visited.add(other);
            next.push(other);
          }
        };
        for (const key of frontier) {
          if (direction !== 'in') for (const edge of outgoing(key)) take(edge, 'out', edge.to);
          if (direction !== 'out') for (const edge of incoming(key)) take(edge, 'in', edge.from);
        }
        frontier = next;
        if (d === 2) break;
      }
      return result;
    },
    describe: (key, language) => describeIn(index, input.languages, key, language),
    logicOf(key) {
      const parsed = parseRefKey(key);
      if (!parsed) return null;
      if (parsed.kind === 'shared') return index.shared.get(parsed.id)?.logic ?? null;
      if (parsed.kind === 'flow') {
        const flow = index.flow.get(parsed.id);
        return flow ? flowLogic(flow) : null;
      }
      if (parsed.kind !== 'node') return null;
      const node = index.nodes.get(parsed.id);
      if (!node) return null;
      return node.sharedSpecId ? (index.shared.get(node.sharedSpecId)?.logic ?? node.logic) : node.logic;
    },
  };
}

/** A flow's edges come from its purpose AND its step notes, so the text a backlink quotes from
 * has to hold all of them: purpose first, then each note in step order, blank-line separated per
 * language. A language with no text anywhere is left out. */
function flowLogic(flow: SpecGraphFlow): LocMap {
  const out: LocMap = {};
  for (const loc of [flow.purpose, ...flow.steps.map((s) => s.note)]) {
    for (const [language, text] of Object.entries(loc)) {
      if (!text?.trim()) continue;
      out[language] = out[language] ? `${out[language]}\n\n${text}` : text;
    }
  }
  return out;
}

// ---- targets without parsing ---------------------------------------------------------------

export function describeRefTargets(input: SpecGraphInput, keys: readonly RefKey[], language: string): Record<string, SpecRefTarget> {
  const index = indexInput(input);
  const out: Record<string, SpecRefTarget> = {};
  for (const key of keys) {
    const target = describeIn(index, input.languages, key, language);
    if (target) out[key] = target;
  }
  return out;
}

/** Everything the `@` picker may offer. include=false items are left out: they are collapsed
 * table repeats and curation noise, not things an author means to point at. */
export function listRefTargets(input: SpecGraphInput, language: string): SpecRefTarget[] {
  const index = indexInput(input);
  const keys: RefKey[] = [
    ...input.screens.map((s) => refKey('screen', s.id)),
    ...input.nodes.filter((n) => n.inclusion.include).map((n) => refKey('node', n.id)),
    ...input.sections.map((s) => refKey('section', s.id)),
    ...input.designs.map((d) => refKey('design', d.id)),
    ...input.sharedSpecs.map((s) => refKey('shared', s.id)),
    ...input.flows.map((f) => refKey('flow', f.id)),
    ...input.actors.map((a) => refKey('actor', a.id)),
  ];
  return keys.map((key) => describeIn(index, input.languages, key, language)).filter((t): t is SpecRefTarget => t !== null);
}

function fold(value: string): string {
  return normalizeSearchText(value.normalize('NFKC')).replace(/\s+/g, ' ').trim();
}

// Coarse targets before items on an equal match. Labels are name-first ("<name> ·<code>"), so a
// screen-code query only *contains* in the screen's label and in every item label on that screen:
// all tie on rank, and without KIND_RANK the screen could fall past the result cap on a screen with
// more items than the limit. KIND_RANK is what keeps the screen first.
const KIND_RANK: Record<SpecRefKind, number> = { screen: 0, flow: 0, actor: 1, shared: 1, section: 2, design: 2, node: 3 };

export interface SearchRefTargetsOptions {
  limit?: number;
  // The screen the author is editing. A rule code is per screen (every screen has its own BR-6),
  // so that screen's rule comes first, then the same code on other screens.
  screenId?: string;
}

export function searchRefTargets(targets: readonly SpecRefTarget[], query: string, options: SearchRefTargetsOptions = {}): SpecRefTarget[] {
  const { limit = 20, screenId } = options;
  const q = fold(query);
  if (!q) return [];
  const ruleCode = parseRuleCodeQuery(query);
  const scored: { target: SpecRefTarget; rank: number }[] = [];
  for (const target of targets) {
    const isRule = target.kind === 'node' && target.specScope === 'screen';
    // An original ID (`B6`, `BR-3`) is the code shown, so it matches exactly, case-insensitively.
    if (target.kind === 'node' && target.externalKey) {
      if (target.externalKey.toLowerCase() === query.trim().toLowerCase()) {
        scored.push({ target, rank: screenId && target.screenId === screenId ? -2 : -1 });
        continue;
      }
      // Its generated number is not shown, so `BR-n` must not reach it.
      if (ruleCode !== null && isRule) continue;
    }
    // A rule's code (BR-n) is not in its label text the viewer folds; match it by number. Only rules:
    // a node moved to the image keeps its number but is no longer a BR.
    if (ruleCode !== null && isRule) {
      // By number only: a label match would let `BR-6` list BR-60..69 too.
      if (target.ruleNumber === ruleCode) scored.push({ target, rank: screenId && target.screenId === screenId ? -2 : -1 });
      continue;
    }
    const label = fold(target.label);
    const haystack = `${label} ${fold(target.screenName ?? '')}`;
    if (!haystack.includes(q)) continue;
    scored.push({ target, rank: label.startsWith(q) ? 0 : 1 });
  }
  scored.sort((a, b) => a.rank - b.rank || KIND_RANK[a.target.kind] - KIND_RANK[b.target.kind] || a.target.label.localeCompare(b.target.label));
  return scored.slice(0, limit).map((s) => s.target);
}

// ---- views over edges ----------------------------------------------------------------------

export interface SpecBacklink {
  from: SpecRefTarget;
  to: RefKey;
  context: string;
  // Present when the source is a shared spec: the items whose logic is that CS's content.
  consumers?: SpecRefTarget[];
}

export function backlinksOf(graph: SpecGraph, edges: readonly SpecEdge[], language: string): SpecBacklink[] {
  const out: SpecBacklink[] = [];
  // One row per source: a sentence naming both a screen and its design is one backlink, not two.
  const seen = new Set<string>();
  for (const edge of edges) {
    if (edge.via !== 'mention') continue;
    if (seen.has(edge.from)) continue;
    const from = graph.describe(edge.from, language);
    if (!from) continue;
    seen.add(edge.from);
    const context = (edge.context.find((c) => c.language === language) ?? edge.context[0])?.text ?? '';
    const backlink: SpecBacklink = { from, to: edge.to, context };
    if (from.kind === 'shared') {
      backlink.consumers = graph
        .incoming(edge.from)
        .filter((e) => e.via === 'consumes')
        .map((e) => graph.describe(e.from, language))
        .filter((t): t is SpecRefTarget => t !== null);
    }
    out.push(backlink);
  }
  return out;
}

export interface SpecRefView {
  key: RefKey;
  label: string;
  broken: boolean;
  // Set when the ref lives in the shared spec this item consumes, not in the item itself.
  viaShared?: RefKey;
}

export function referencesOf(graph: SpecGraph, key: RefKey, language: string): SpecRefView[] {
  const view = (edge: SpecEdge, viaShared?: RefKey): SpecRefView => ({
    key: edge.to,
    label: graph.describe(edge.to, language)?.label ?? edge.fallbackLabel,
    broken: edge.broken,
    ...(viaShared ? { viaShared } : {}),
  });
  const out: SpecRefView[] = [];
  for (const edge of graph.outgoing(key)) {
    if (edge.via === 'mention') out.push(view(edge));
    else for (const inner of graph.outgoing(edge.to)) if (inner.via === 'mention') out.push(view(inner, edge.to));
  }
  return out;
}
