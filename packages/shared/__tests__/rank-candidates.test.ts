import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractNodes, type FigmaNode } from '../extract';
import { rankCandidates, type RankableCandidate } from '../rank-candidates';

// Same real table fixture as extract.test.ts -- the design system + table-scale mess that
// motivated this whole pivot, so ranking is tuned against real names/sizes, not lookalikes.
const tableFixturePath = fileURLToPath(new URL('./fixtures/raw-nodes-table.json', import.meta.url));
const tableRaw = JSON.parse(readFileSync(tableFixturePath, 'utf-8'));
const TABLE_ROOT_ID = '232:243';
const tableRoot: FigmaNode = tableRaw.nodes[TABLE_ROOT_ID].document;
const { candidates: tableCandidates } = extractNodes(tableRoot);
const included = tableCandidates.filter((c) => !c.collapsed);

function centerOf(bbox: { x: number; y: number; w: number; h: number }) {
  return { x: bbox.x + bbox.w / 2, y: bbox.y + bbox.h / 2 };
}

// The caller's job, not rankCandidates' -- mirrors what the authoring board will do
// client-side before calling rankCandidates (see phase-02 plan).
function hitTest(point: { x: number; y: number }) {
  return included.filter(
    (c) => point.x >= c.bbox.x && point.x <= c.bbox.x + c.bbox.w && point.y >= c.bbox.y && point.y <= c.bbox.y + c.bbox.h,
  );
}

describe('rankCandidates (real table fixture)', () => {
  it('search box: ranks the search component above its own text label and its wrapper frames', () => {
    // "mms_Search Bar/ Default" is nested in "mms_filter" < "Filter" < "Tab" < the
    // whole-screen root instance, and contains a nested "Text" (the placeholder) that is
    // geometrically tighter -- the component tier must still win.
    const searchBar = included.find((c) => c.figmaName === 'mms_Search Bar/ Default');
    expect(searchBar).toBeDefined();
    const point = centerOf(searchBar!.bbox);
    const hits = hitTest(point);
    expect(hits.length).toBeGreaterThan(3); // sanity: real overlap, not a trivial singleton

    const ranked = rankCandidates(hits, point);
    expect(ranked[0].figmaNodeId).toBe(searchBar!.figmaNodeId);
  });

  it('table cell: ranks the cell component above the row/table/tab wrapper frames', () => {
    const cell = included.find((c) => c.figmaName === 'Table-Cell/Text');
    expect(cell).toBeDefined();
    const point = centerOf(cell!.bbox);
    const hits = hitTest(point);
    expect(hits.length).toBeGreaterThan(3);

    const ranked = rankCandidates(hits, point);
    expect(ranked[0].figmaName).toBe('Table-Cell/Text');
    // Not buried under the row/list/table wrappers this point is also nested inside.
    const wrapperNames = ['Table/Row', 'Table', 'List', 'Tab', 'Admin View/ Full View'];
    expect(wrapperNames).not.toContain(ranked[0].figmaName);
  });

  it('lone TEXT: a click that hits nothing but a TEXT candidate still resolves to it', () => {
    // Synthetic since 2026-10-02: the table fixture's only un-nested TEXT candidate was a hidden
    // layer, which extractNodes now drops -- so the real fixture no longer has this case.
    const loneText: RankableCandidate = {
      figmaNodeId: 'text-1', figmaName: 'Label', itemType: 'Text', textContent: 'Label', bbox: { x: 0.4, y: 0.4, w: 0.1, h: 0.02 },
    };
    const point = centerOf(loneText.bbox);

    const ranked = rankCandidates([loneText], point);

    expect(ranked[0].figmaNodeId).toBe('text-1');
  });

  it('collapsed repeat-group members sort after their representative on an exact tie', () => {
    // Synthetic: two structurally-identical candidates, only one flagged collapsed --
    // isolates the tiebreak from the size/tier scoring exercised by the real-fixture cases.
    const base: RankableCandidate = {
      figmaNodeId: 'rep', figmaName: 'Table-Cell/Text', itemType: 'Other',
      bbox: { x: 0, y: 0, w: 0.05, h: 0.05 }, figmaComponentId: 'comp:1',
    };
    const rep = { ...base, figmaNodeId: 'rep', collapsed: false };
    const repeat = { ...base, figmaNodeId: 'repeat-2', collapsed: true };

    const ranked = rankCandidates([repeat, rep], undefined);
    expect(ranked[0].figmaNodeId).toBe('rep');
  });

  it('queryText boosts a matching candidate even when it is not the tightest fit', () => {
    const pool: RankableCandidate[] = [
      { figmaNodeId: 'a', figmaName: 'Password', itemType: 'Other', bbox: { x: 0, y: 0, w: 0.01, h: 0.01 }, figmaComponentId: 'comp:1' },
      { figmaNodeId: 'b', figmaName: 'SearchField', itemType: 'Other', bbox: { x: 0, y: 0, w: 0.2, h: 0.2 }, figmaComponentId: 'comp:2' },
    ];
    const ranked = rankCandidates(pool, undefined, { queryText: 'SearchField' });
    expect(ranked[0].figmaNodeId).toBe('b');
  });

  it('returns an empty list for an empty input without throwing', () => {
    expect(rankCandidates([], undefined)).toEqual([]);
  });
});
