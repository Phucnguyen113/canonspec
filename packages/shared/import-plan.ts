import type { ImportLanguageMap } from './import-languages';
import type { LocMap } from './loc-access';
// Excel import v2 (Phase 4): decides what to create/update from a parsed sheet, without
// touching the DB -- the caller (apps/web/src/lib/excel/import.ts) resolves this plan into
// actual Section/Node/Spec writes inside a transaction. Kept pure so idempotency and anchor
// assignment are unit-testable without prisma.
import type { ParsedItem, ParseResult } from './parse';
import { mapRawItemType } from './type-mapping';
import { matchItems, type MatchableItem, type MatchCandidate } from './match-items';
import type { BBoxPercent, ItemType, Loc } from './specbundle.schema';

export interface ExistingNodeRef {
  id: string;
  // The existing node's name in the language this import matches on, raw (un-normalized) --
  // normalized internally so the caller doesn't have to duplicate normalizeKey's rules.
  matchName: string;
  // The Figma candidate this node is already anchored to in the design being imported into,
  // if any -- excluded from the match pool so a re-import (or a second item that happens to
  // share text) can never steal an anchor a prior import/curation already claimed.
  figmaNodeId: string | null;
}

export interface SpecFields {
  required: boolean;
  min: string | null;
  max: string | null;
  default: string | null;
  formatPlaceholder: string | null;
  logic: LocMap;
}

export interface NodeAnchor {
  designId: string;
  figmaNodeId: string;
  figmaName: string;
  textContent: string | null;
  figmaComponentId: string | null;
  bbox: BBoxPercent;
  zOrder: number;
}

export interface NodeToCreate {
  sectionCode: string | null;
  itemName: Loc;
  itemType: ItemType;
  spec: SpecFields;
  // null => anchorStatus 'none' (no visual anchor yet); present => 'suggested' (auto-matched,
  // unconfirmed -- the board's confirm/re-anchor flow, Phase 6, is what promotes it).
  anchor: NodeAnchor | null;
}

export interface SpecUpdate {
  nodeId: string;
  spec: SpecFields;
}

export interface ImportPlan {
  toCreate: NodeToCreate[];
  toUpdateSpec: SpecUpdate[];
  warnings: string[];
}

export interface PlanImportInput {
  parseResult: ParseResult;
  existingNodes: ExistingNodeRef[];
  // Full (non-collapsed) candidate pool for the design being imported into. Ignored
  // entirely when designId is null (screen has no design yet -- everything imports
  // Unanchored, matching against nothing).
  candidates: MatchCandidate[];
  designId: string | null;
  // Which language each column of THIS file holds. The template's own labels say `VN` and `JP`;
  // what those mean is a fact about the import, not about the project.
  languages: ImportLanguageMap;
}

function normalizeKey(en: string): string {
  return en.trim().toLowerCase();
}

function toSpecFields(item: ParsedItem): SpecFields {
  return {
    required: item.required,
    min: item.min,
    max: item.max,
    default: item.default,
    // Only the languages this file actually carries. A two-column template is not a statement
    // that every other language is blank, so the caller merges rather than replaces.
    logic: item.logic,
    formatPlaceholder: item.formatPlaceholder,
  };
}

export function planImport(input: PlanImportInput): ImportPlan {
  const { parseResult, existingNodes, candidates, designId, languages } = input;

  // Grouped (not a 1:1 Map) because the key -- normalize(itemName.en) -- has no DB-level
  // uniqueness constraint on Node: two hand-authored items (or items from two different
  // sheets imported into the same screen) can legitimately share a name. A naive last-one-
  // wins Map would silently misdirect a Spec update to the wrong node.
  const existingByKey = new Map<string, ExistingNodeRef[]>();
  for (const n of existingNodes) {
    const key = normalizeKey(n.matchName);
    if (!key) continue;
    const group = existingByKey.get(key);
    if (group) group.push(n);
    else existingByKey.set(key, [n]);
  }
  const anchoredFigmaNodeIds = new Set(existingNodes.map((n) => n.figmaNodeId).filter((id): id is string => id != null));
  const availableCandidates = candidates.filter((c) => !anchoredFigmaNodeIds.has(c.figmaNodeId));

  const warnings: string[] = parseResult.warnings.map((w) => `Row ${w.row}: ${w.reason}`);
  const toUpdateSpec: SpecUpdate[] = [];
  // Only items with no existing node (by key) are candidates for auto-match -- a re-imported
  // item that already has a node keeps whatever anchor curation gave it, untouched.
  const newItemIndexes: number[] = [];

  for (let i = 0; i < parseResult.items.length; i++) {
    const item = parseResult.items[i];
    const key = normalizeKey(item.itemName[languages.nameLine1] ?? '');
    if (!key) {
      warnings.push(`Item at row position ${i} has no name in ${languages.nameLine1} -- skipped (not created, not updated)`);
      continue;
    }
    const matches = existingByKey.get(key) ?? [];
    if (matches.length === 1) {
      toUpdateSpec.push({ nodeId: matches[0].id, spec: toSpecFields(item) });
    } else if (matches.length > 1) {
      // Ambiguous: multiple existing nodes share this name. Guessing which one to update
      // risks silently overwriting the wrong node's Spec -- skip instead, matching this
      // function's overall "never guess when unsure" posture (see match-items.ts).
      warnings.push(
        `Item at row position ${i} ("${item.itemName[languages.nameLine1]}") matches ${matches.length} existing nodes by name -- skipped (ambiguous, Spec not updated)`,
      );
    } else {
      newItemIndexes.push(i);
    }
  }

  const matchableItems: MatchableItem[] = newItemIndexes.map((i) => {
    const item = parseResult.items[i];
    // `?? ''` rather than a narrower type: matching still keys on the English column of the
    // customer's own template (#41 moves it onto a declared language), and `Loc` no longer
    // promises the key is there.
    return {
      index: i,
      // The declared languages mapped onto the roles matching actually plays them in: line 1 of
      // the Name cell is what Figma layer names are written in, line 2 what the design's own
      // text uses.
      itemName: {
        layerName: item.itemName[languages.nameLine1] ?? '',
        designText: item.itemName[languages.nameLine2] ?? '',
      },
      itemType: mapRawItemType(item.itemType),
    };
  });
  // No design yet -> nothing to anchor to, so matching is skipped entirely rather than run
  // against an empty/irrelevant pool.
  const { assignments } = designId ? matchItems(matchableItems, availableCandidates) : { assignments: [] };
  const assignmentByItemIndex = new Map(assignments.map((a) => [a.itemIndex, a]));

  const toCreate: NodeToCreate[] = newItemIndexes.map((i) => {
    const item = parseResult.items[i];
    const assignment = assignmentByItemIndex.get(i);
    const anchor: NodeAnchor | null =
      assignment && designId
        ? {
            designId,
            figmaNodeId: assignment.candidate.figmaNodeId,
            figmaName: assignment.candidate.figmaName,
            textContent: assignment.candidate.textContent ?? null,
            figmaComponentId: assignment.candidate.figmaComponentId ?? null,
            bbox: assignment.candidate.bbox,
            zOrder: assignment.candidate.zOrder ?? 0,
          }
        : null;

    return {
      sectionCode: item.sectionCode,
      itemName: item.itemName,
      itemType: mapRawItemType(item.itemType),
      spec: toSpecFields(item),
      anchor,
    };
  });

  return { toCreate, toUpdateSpec, warnings };
}
