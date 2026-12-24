// SpecBundle.refs builder (2026-09-30-spec-references). Pure: build-bundle.ts hands it the
// project graph and the logic that is actually going into the bundle.
//
// Two audiences. `team` (/view, behind a login) sees everything a curate user would. `customer`
// (the exported file) never sees a shared spec's code or name -- CONTEXT.md keeps both internal
// -- not in a chip, not in a popover, and not in the raw JSON a reader can View Source. That is
// why the logic itself is scrubbed (scrubSharedRefLabels) before it is handed here.
import { itemCodeLabel } from './item-code';
import type { LocMap } from './loc-access';
import { extractSpecRefs, formatRefTargetLabel, type SpecEdge, type SpecGraph, type SpecRefTarget } from './spec-graph';
import { refKey, rewriteRefLabels, type RefKey } from './spec-ref';
import type { Loc, SpecBundleBacklink, SpecBundleRefs, SpecBundleRefTarget } from './specbundle.schema';

export const CUSTOMER_SHARED_REF_LABEL = 'rule';
export type RefAudience = 'team' | 'customer';

export function scrubSharedRefLabels(loc: LocMap): LocMap {
  const out: LocMap = {};
  for (const [language, text] of Object.entries(loc)) {
    out[language] = text ? rewriteRefLabels(text, (kind, _id, label) => (kind === 'shared' ? CUSTOMER_SHARED_REF_LABEL : label)) : text;
  }
  return out;
}

export interface BundleRefsOptions {
  graph: SpecGraph;
  languages: readonly string[];
  audience: RefAudience;
  // Where following a target leads for THIS bundle; undefined = label only.
  hrefFor: (target: SpecRefTarget) => string | undefined;
}

// `key` is `node:<id>` for the logic of a bundle item and `reading:<id>` for a text of the reading
// block (whose items may be on no design), so `outgoing` can say who mentions whom.
// A text with no item of its own (flow/overview prose) passes any other key and stays out of it.
export interface BundleRefText {
  key: string;
  logic: LocMap;
}

export function buildSpecBundleRefs(
  input: BundleRefsOptions & { screenId: string; texts: readonly BundleRefText[]; bundleNodeIds: readonly string[] },
): SpecBundleRefs | undefined {
  const { graph, languages, audience, hrefFor } = input;
  const primary = languages[0] ?? 'vi';
  const customer = audience === 'customer';
  const labelLoc = (target: SpecRefTarget): Loc => Object.fromEntries(languages.map((l) => [l, formatRefTargetLabel(target, l, languages)]));
  const prepare = (loc: LocMap): LocMap => (customer ? scrubSharedRefLabels(loc) : loc);

  const nameLoc = (target: SpecRefTarget): Loc =>
    Object.fromEntries(languages.map((l) => [l, typeof target.name === 'string' ? target.name : (target.name[l] ?? '')]));
  // Same screen as the bundle: the item's own code. Elsewhere it is ambiguous without the screen.
  const codeOf = (target: SpecRefTarget): string | undefined => {
    if (target.kind === 'screen') return target.screenCode;
    if (target.kind === 'section') return target.prefix.includes(' · ') ? target.prefix.slice(target.prefix.lastIndexOf(' · ') + 3) : target.prefix;
    if (target.kind !== 'node' || target.badge == null) return undefined;
    const own = itemCodeLabel({ specScope: target.specScope ?? 'node', badge: target.badge, ruleNumber: target.ruleNumber, externalKey: target.externalKey });
    return target.screenId === input.screenId || !target.screenCode ? own : `${target.screenCode} ${own}`;
  };

  const inBundle = new Set(input.bundleNodeIds);
  const targets: Record<string, SpecBundleRefTarget> = {};
  // A queue, not a loop over `texts`: a shared spec's popover content can hold refs of its own.
  const queue: { loc: LocMap; direct: boolean }[] = input.texts.map((t) => ({ loc: t.logic, direct: true }));
  while (queue.length > 0) {
    const { loc, direct } = queue.shift()!;
    for (const text of Object.values(loc)) {
      if (!text) continue;
      for (const ref of extractSpecRefs(text)) {
        const key = refKey(ref.kind, ref.id);
        if (targets[key]) continue;
        const target = graph.describe(key, primary);
        if (!target) {
          const label = ref.kind === 'shared' && customer ? {} : Object.fromEntries(languages.map((l) => [l, ref.label]));
          targets[key] = { kind: ref.kind, label, broken: true, exported: false };
        } else if (ref.kind === 'shared') {
          // One level, like a node peek below: a shared spec met inside a popover renders as a plain chip.
          const logic = direct ? graph.logicOf(key) : null;
          const sharedLogic = logic ? prepare(logic) : undefined;
          targets[key] = { kind: 'shared', label: customer ? {} : labelLoc(target), broken: false, exported: false, ...(sharedLogic ? { sharedLogic } : {}) };
          if (sharedLogic) queue.push({ loc: sharedLogic, direct: false });
        } else {
          const href = hrefFor(target);
          // One level: only a ref written in the bundle's own texts gets a peek. Refs inside a peek
          // still resolve as targets (so their chips render) but carry no text of their own.
          // An item of this bundle carries no copy either: its text is already in the bundle
          // (specs[id] / logic[i], scrubbed the same way) and the viewer reads it there.
          const peekSource = direct && ref.kind === 'node' && target.exported && !inBundle.has(ref.id) ? graph.logicOf(key) : null;
          const peek = peekSource ? prepare(peekSource) : undefined;
          if (peek) queue.push({ loc: peek, direct: false });
          const code = codeOf(target);
          const otherScreen = target.screenId !== input.screenId && target.screenName;
          targets[key] = {
            kind: ref.kind,
            label: labelLoc(target),
            broken: false,
            exported: target.exported,
            ...(ref.kind === 'node' || ref.kind === 'section' || ref.kind === 'screen' ? { name: nameLoc(target) } : {}),
            ...(code ? { code } : {}),
            ...(otherScreen && (ref.kind === 'node' || ref.kind === 'section') ? { screenName: target.screenName } : {}),
            ...(peek ? { peek } : {}),
            ...(ref.kind === 'node' && target.specScope === 'screen' ? { isRule: true } : {}),
            ...(target.screenId ? { screenId: target.screenId } : {}),
            ...(href ? { href } : {}),
          };
        }
      }
    }
  }

  // The sentence the source wrote, taken from its (prepared) logic -- never from the raw edge
  // context, which for a customer could carry another shared spec's label.
  const contextFor = (sourceLogic: LocMap | null, to: RefKey): Loc => {
    const out: Loc = {};
    if (!sourceLogic) return out;
    for (const [language, text] of Object.entries(prepare(sourceLogic))) {
      if (!text) continue;
      const hit = extractSpecRefs(text).find((r) => refKey(r.kind, r.id) === to);
      if (hit) out[language] = hit.context;
    }
    return out;
  };

  const backlinks = (edges: SpecEdge[]): SpecBundleBacklink[] => {
    const out: SpecBundleBacklink[] = [];
    const seen = new Set<string>();
    for (const edge of edges) {
      if (edge.via !== 'mention') continue;
      const context = contextFor(graph.logicOf(edge.from), edge.to);
      const sources = edge.from.startsWith('shared:')
        ? graph.incoming(edge.from).filter((e) => e.via === 'consumes').map((e) => e.from)
        : [edge.from];
      for (const source of sources) {
        const target = graph.describe(source, primary);
        if (!target || !target.exported || seen.has(source)) continue;
        seen.add(source);
        const href = hrefFor(target);
        out.push({ from: source, label: labelLoc(target), ...(href ? { href } : {}), ...(target.screenId ? { screenId: target.screenId } : {}), context });
      }
    }
    return out;
  };

  const incoming: Record<string, SpecBundleBacklink[]> = {};
  for (const nodeId of input.bundleNodeIds) {
    const list = backlinks(graph.incoming(refKey('node', nodeId)));
    if (list.length > 0) incoming[`node:${nodeId}`] = list;
  }
  const screenList = backlinks(graph.incomingToScreen(input.screenId));
  if (screenList.length > 0) incoming[`screen:${input.screenId}`] = screenList;

  // Only items of this bundle and texts of its reading block (keys from input.texts); a peeked target is never a key. Order the primary language wrote it, then the other languages.
  const refKeysIn = (logic: LocMap | null): RefKey[] => {
    const out: RefKey[] = [];
    if (!logic) return out;
    const order = [...languages, ...Object.keys(logic).filter((l) => !languages.includes(l))];
    for (const language of order) {
      const text = logic[language];
      if (!text) continue;
      for (const ref of extractSpecRefs(text)) {
        const key = refKey(ref.kind, ref.id);
        if (!out.includes(key)) out.push(key);
      }
    }
    return out;
  };
  const outgoing: Record<string, RefKey[]> = {};
  const bundleIds = new Set(input.bundleNodeIds.map((id) => `node:${id}`));
  for (const { key, logic } of input.texts) {
    if (!bundleIds.has(key) && !key.startsWith('reading:')) continue;
    const list = refKeysIn(logic);
    if (list.length > 0) outgoing[key] = list;
  }
  if (Object.keys(targets).length === 0 && Object.keys(incoming).length === 0) return undefined;
  return { targets, incoming, outgoing };
}
