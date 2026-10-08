import { describe, expect, it } from 'vitest';
import { planImport, type ExistingNodeRef, type PlanImportInput } from '../import-plan';
import { DEFAULT_IMPORT_LANGUAGE_MAP } from '../import-languages';
import type { ParsedItem, ParseResult } from '../parse';
import type { MatchCandidate } from '../match-items';

function parsedItem(overrides: Partial<ParsedItem> & { en: string; ja?: string }): ParsedItem {
  const { en, ja, ...rest } = overrides;
  return {
    sectionCode: null,
    itemName: { en, ja: ja ?? en },
    itemType: 'Text',
    required: false,
    min: null,
    max: null,
    default: null,
    formatPlaceholder: null,
    logic: { vi: '', ja: '' },
    ...rest,
  };
}

function parseResult(items: ParsedItem[], warnings: ParseResult['warnings'] = []): ParseResult {
  return { sections: [], items, warnings };
}

function candidate(figmaNodeId: string, opts: Partial<MatchCandidate> = {}): MatchCandidate {
  return {
    figmaNodeId,
    figmaName: opts.figmaName ?? figmaNodeId,
    itemType: opts.itemType ?? 'Text',
    textContent: opts.textContent,
    bbox: opts.bbox ?? { x: 0, y: 0, w: 0.1, h: 0.1 },
    figmaComponentId: opts.figmaComponentId ?? null,
    badge: opts.badge ?? 1,
    zOrder: opts.zOrder ?? 5,
  };
}

const NO_EXISTING: ExistingNodeRef[] = [];

describe('planImport', () => {
  it('re-importing the same parse result against its own existing nodes creates nothing, only updates specs', () => {
    const items = [parsedItem({ en: 'Login', ja: 'ログイン', required: true })];
    const existing: ExistingNodeRef[] = [{ id: 'node-1', matchName: 'Login', figmaNodeId: null }];
    const input: PlanImportInput = { parseResult: parseResult(items), existingNodes: existing, candidates: [], designId: null, languages: DEFAULT_IMPORT_LANGUAGE_MAP };

    const plan = planImport(input);

    expect(plan.toCreate).toEqual([]);
    expect(plan.toUpdateSpec).toHaveLength(1);
    expect(plan.toUpdateSpec[0].nodeId).toBe('node-1');
    expect(plan.toUpdateSpec[0].spec.required).toBe(true);
  });

  it('creates a new item with full anchor fields (bbox + designId together) when it matches a candidate', () => {
    const items = [parsedItem({ en: 'Login', ja: 'ログイン', itemType: 'Button' })];
    const cand = candidate('c1', { itemType: 'Button', textContent: 'ログイン', bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.05 }, zOrder: 7 });
    const input: PlanImportInput = {
      parseResult: parseResult(items),
      existingNodes: NO_EXISTING,
      candidates: [cand],
      designId: 'design-1',
      languages: DEFAULT_IMPORT_LANGUAGE_MAP,
    };

    const plan = planImport(input);

    expect(plan.toCreate).toHaveLength(1);
    const created = plan.toCreate[0];
    expect(created.anchor).not.toBeNull();
    expect(created.anchor?.designId).toBe('design-1');
    expect(created.anchor?.bbox).toEqual({ x: 0.1, y: 0.2, w: 0.3, h: 0.05 });
    expect(created.anchor?.figmaNodeId).toBe('c1');
    expect(created.anchor?.zOrder).toBe(7);
  });

  it('creates a new item with no bbox/designId when it has no match', () => {
    const items = [parsedItem({ en: 'Zebra quantity', ja: '無関係なフィールド', itemType: 'Textbox' })];
    const cand = candidate('c1', { itemType: 'Textbox', figmaName: 'purple_widget_container', textContent: 'something else entirely' });
    const input: PlanImportInput = {
      parseResult: parseResult(items),
      existingNodes: NO_EXISTING,
      candidates: [cand],
      designId: 'design-1',
      languages: DEFAULT_IMPORT_LANGUAGE_MAP,
    };

    const plan = planImport(input);

    expect(plan.toCreate).toHaveLength(1);
    expect(plan.toCreate[0].anchor).toBeNull();
  });

  it('warns and skips creating a node for an item with no name in the matching language', () => {
    const items = [parsedItem({ en: '', ja: '名前なし' })];
    const input: PlanImportInput = { parseResult: parseResult(items), existingNodes: NO_EXISTING, candidates: [], designId: null, languages: DEFAULT_IMPORT_LANGUAGE_MAP };

    const plan = planImport(input);

    expect(plan.toCreate).toEqual([]);
    expect(plan.toUpdateSpec).toEqual([]);
    // The warning names the language it looked in, so a mis-set column mapping is diagnosable
    // from the report rather than only from the absence of rows.
    expect(plan.warnings.some((w) => w.includes('no name in en'))).toBe(true);
  });

  it('skips (with a warning) rather than guessing when a key matches more than one existing node', () => {
    // itemName.en has no DB-level uniqueness constraint on Node -- two hand-authored items
    // (or items from two different sheets imported into the same screen) can legitimately
    // share a name. A naive last-one-wins Map would silently route this Spec update to
    // whichever of the two nodes happened to be last in the array.
    const items = [parsedItem({ en: 'Note', ja: 'Note', required: true })];
    const existing: ExistingNodeRef[] = [
      { id: 'node-a', matchName: 'Note', figmaNodeId: null },
      { id: 'node-b', matchName: 'Note', figmaNodeId: null },
    ];
    const input: PlanImportInput = { parseResult: parseResult(items), existingNodes: existing, candidates: [], designId: null, languages: DEFAULT_IMPORT_LANGUAGE_MAP };

    const plan = planImport(input);

    expect(plan.toCreate).toEqual([]);
    expect(plan.toUpdateSpec).toEqual([]);
    expect(plan.warnings.some((w) => w.includes('ambiguous'))).toBe(true);
  });

  it('never assigns a candidate already anchored by an existing node to a new item', () => {
    const items = [parsedItem({ en: 'Login', ja: 'ログイン', itemType: 'Button' })];
    const cand = candidate('c1', { itemType: 'Button', textContent: 'ログイン' });
    // c1 is already claimed by an existing (unrelated-by-name) node in this design.
    const existing: ExistingNodeRef[] = [{ id: 'node-old', matchName: 'Some other item', figmaNodeId: 'c1' }];
    const input: PlanImportInput = {
      parseResult: parseResult(items),
      existingNodes: existing,
      candidates: [cand],
      designId: 'design-1',
      languages: DEFAULT_IMPORT_LANGUAGE_MAP,
    };

    const plan = planImport(input);

    expect(plan.toCreate).toHaveLength(1);
    expect(plan.toCreate[0].anchor).toBeNull();
  });
});
