import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extractNodes, type FigmaNode } from '../extract';

// Figma API response captured from a real file (text content anonymized), file
// "Sample App", frame "[Ad_L_001] Login_input" -- real structure, not a synthetic lookalike.
const fixturePath = fileURLToPath(new URL('./fixtures/raw-nodes.json', import.meta.url));
const raw = JSON.parse(readFileSync(fixturePath, 'utf-8'));
const ROOT_ID = '239:3454';
const realRoot: FigmaNode = raw.nodes[ROOT_ID].document;

describe('extractNodes (real Figma fixture)', () => {
  it('matches the measured noise ratio (22/64 once hidden layers are dropped; Phase 1 measured 26/80 with them)', () => {
    const { candidates, totalNodes } = extractNodes(realRoot);
    expect(totalNodes).toBe(64);
    expect(candidates).toHaveLength(22);
  });

  it('never includes the root frame itself as a candidate', () => {
    const { candidates } = extractNodes(realRoot);
    expect(candidates.find((c) => c.figmaNodeId === ROOT_ID)).toBeUndefined();
  });

  it('computes bbox% exactly for a known node (2_Mail email field)', () => {
    const { candidates } = extractNodes(realRoot);
    const mail = candidates.find((c) => c.figmaName === '2_Mail');
    expect(mail).toBeDefined();
    expect(mail!.bbox.x).toBeCloseTo(0.36944444444444446, 10);
    expect(mail!.bbox.y).toBeCloseTo(0.4423828125, 10);
    expect(mail!.bbox.w).toBeCloseTo(0.2611111111111111, 10);
    expect(mail!.bbox.h).toBeCloseTo(0.06640625, 10);
  });

  it('assigns unique, contiguous badges in reading order (top-to-bottom, then left-to-right)', () => {
    const { candidates } = extractNodes(realRoot);
    const badges = candidates.map((c) => c.badge).sort((a, b) => a - b);
    expect(badges).toEqual(Array.from({ length: candidates.length }, (_, i) => i + 1));

    for (let i = 1; i < candidates.length; i++) {
      const prev = candidates[i - 1];
      const curr = candidates[i];
      const readsAfter = curr.bbox.y > prev.bbox.y || (curr.bbox.y === prev.bbox.y && curr.bbox.x >= prev.bbox.x);
      expect(readsAfter).toBe(true);
    }
  });

  it('assigns unique zOrder values usable as a hit-test tiebreaker', () => {
    const { candidates } = extractNodes(realRoot);
    const zOrders = candidates.map((c) => c.zOrder);
    expect(new Set(zOrders).size).toBe(zOrders.length);
  });

  it('flags nested candidates via nestedInFigmaId (21/22 nested; 25/26 in Phase 1 before hidden layers were dropped)', () => {
    const { candidates } = extractNodes(realRoot);
    expect(candidates.filter((c) => c.nestedInFigmaId).length).toBe(21);
  });

  it('reads TEXT content from `characters`, never from the (possibly stale) layer `name`', () => {
    const { candidates } = extractNodes(realRoot);
    // Real case found in Phase 1: a label layer named "面接時間" ("interview time") renders
    // "メールアドレス" ("email address") because the component was reused without renaming
    // the layer. Using `name` here would silently produce wrong spec content.
    const staleNamed = candidates.find((c) => c.figmaName === '面接時間' && c.textContent === 'メールアドレス');
    expect(staleNamed).toBeDefined();
  });
});

// Real Figma API response for the "Ad_CL_001| Table_Fit Screen" frame ("Admin - Candidate
// list") -- the 2049-node table screen whose import produced 1303 candidates and motivated
// repeated-structure collapse. Its rows are plain FRAMEs named "Table/Row" (detached
// components), while the cells inside are INSTANCEs -- both grouping paths are exercised.
const tableFixturePath = fileURLToPath(new URL('./fixtures/raw-nodes-table.json', import.meta.url));
const tableRaw = JSON.parse(readFileSync(tableFixturePath, 'utf-8'));
const TABLE_ROOT_ID = '232:243';
const tableRoot: FigmaNode = tableRaw.nodes[TABLE_ROOT_ID].document;

describe('extractNodes repeated-structure collapse (real table fixture)', () => {
  const { candidates, totalNodes } = extractNodes(tableRoot);
  const included = candidates.filter((c) => !c.collapsed);
  const collapsed = candidates.filter((c) => c.collapsed);

  it('counts the full tree even though collapsed subtrees are not enumerated', () => {
    expect(totalNodes).toBe(1519);
  });

  it('collapses the candidate set from 1303 (pre-collapse) to the measured baseline', () => {
    // 252 included is the floor reachable without merging distinct columns: the 18-column
    // head row alone is legitimately ~54 nodes (cell + title + text per column). The
    // plan's <=150 guess assumed distinct-figmaName ~ distinct-element, which the fixture
    // disproves. Exact values so any future tuning of REPEAT_MIN/tolerances is a
    // conscious, test-visible decision.
    // Re-measured 2026-10-02 after hidden layers were dropped (was 446/393/53).
    expect(candidates).toHaveLength(293);
    expect(included).toHaveLength(252);
    expect(collapsed).toHaveLength(41);
  });

  it('collapses the 10 Table/Row FRAMEs to one representative with 9 repeats pointing at it', () => {
    const rows = candidates.filter((c) => c.figmaName === 'Table/Row');
    expect(rows).toHaveLength(10);
    const reps = rows.filter((c) => !c.collapsed);
    expect(reps).toHaveLength(1);
    const rep = reps[0];
    // Representative = first in reading order = the top-most row.
    expect(rows.every((r) => r.collapsed ? r.bbox.y > rep.bbox.y : true)).toBe(true);
    for (const r of rows.filter((c) => c.collapsed)) {
      expect(r.collapsedIntoFigmaId).toBe(rep.figmaNodeId);
    }
  });

  it("keeps the representative row's full subtree and drops collapsed rows' subtrees", () => {
    // First cell of the kept (top) row vs. the same-position cell of row 2.
    expect(candidates.find((c) => c.figmaNodeId === 'I44922:78449;62404:361762')).toBeDefined();
    expect(candidates.find((c) => c.figmaNodeId === 'I44922:78449;62404:361781')).toBeUndefined();
  });

  it('never collapses horizontal same-component runs (head-row cells are distinct columns)', () => {
    const headers = candidates.filter((c) => c.figmaName === 'Table-Cell/Header');
    // 18 across the head row + 3 in the frozen-columns overlay -- all preserved even
    // though 16 of them share one componentId, because they sit side by side.
    expect(headers).toHaveLength(21);
    expect(headers.every((c) => !c.collapsed)).toBe(true);
  });

  it('numbers non-collapsed candidates first so the default-visible set has contiguous badges', () => {
    expect(included.map((c) => c.badge).sort((a, b) => a - b)).toEqual(
      Array.from({ length: included.length }, (_, i) => i + 1),
    );
    expect(Math.min(...collapsed.map((c) => c.badge))).toBe(included.length + 1);
  });

  it('carries figmaComponentId through for INSTANCE candidates', () => {
    const cell = candidates.find((c) => c.figmaNodeId === 'I44922:78449;62404:361762');
    expect(cell?.figmaComponentId).toBe('43934:115167');
  });
});

describe('extractNodes collapse regression (Login fixture must be unaffected)', () => {
  it('yields the exact same candidate set as before collapse existed', () => {
    const { candidates, totalNodes } = extractNodes(realRoot);
    expect(totalNodes).toBe(64);
    expect(candidates).toHaveLength(22);
    expect(candidates.every((c) => !c.collapsed && !c.collapsedIntoFigmaId)).toBe(true);
    // No repeat groups -> the included-first badge partition is a no-op and reading-order
    // numbering is untouched.
    expect(candidates.map((c) => c.badge)).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
  });
});

describe('extractNodes (synthetic edge cases)', () => {
  const frame = (children: FigmaNode[], overrides: Partial<FigmaNode> = {}): FigmaNode => ({
    id: 'root',
    name: 'Dashboard', // deliberately does NOT match FRAME_STOPWORDS -- proves the fix isn't name-luck
    type: 'FRAME',
    absoluteBoundingBox: { x: 0, y: 0, width: 1000, height: 1000 },
    children,
    ...overrides,
  });

  it('excludes the root frame even when its name would otherwise pass the filter', () => {
    const child: FigmaNode = {
      id: 'child-frame',
      name: 'Card', // also does not match stopwords -- must be included
      type: 'FRAME',
      absoluteBoundingBox: { x: 100, y: 100, width: 200, height: 200 },
    };
    const { candidates } = extractNodes(frame([child]));
    expect(candidates.map((c) => c.figmaNodeId)).toEqual(['child-frame']);
  });

  it('excludes small icon instances (<=24px) but keeps larger component instances', () => {
    const icon: FigmaNode = {
      id: 'icon-1',
      name: 'Icon/Mail',
      type: 'INSTANCE',
      absoluteBoundingBox: { x: 0, y: 0, width: 20, height: 20 },
    };
    const bigInstance: FigmaNode = {
      id: 'card-1',
      name: 'ProductCard',
      type: 'INSTANCE',
      absoluteBoundingBox: { x: 0, y: 0, width: 300, height: 150 },
    };
    const { candidates } = extractNodes(frame([icon, bigInstance]));
    expect(candidates.map((c) => c.figmaNodeId)).toEqual(['card-1']);
  });

  it('excludes VECTOR/RECTANGLE/ELLIPSE/LINE decoration and does not recurse into them', () => {
    const rect: FigmaNode = {
      id: 'deco-1',
      name: 'Background',
      type: 'RECTANGLE',
      absoluteBoundingBox: { x: 0, y: 0, width: 1000, height: 1000 },
      // Even if a decoration shape somehow had children, they must never surface.
      children: [
        { id: 'should-not-appear', name: 'Ghost', type: 'TEXT', characters: 'nope', absoluteBoundingBox: { x: 0, y: 0, width: 10, height: 10 } },
      ],
    };
    const { candidates } = extractNodes(frame([rect]));
    expect(candidates).toHaveLength(0);
  });

  it('excludes TEXT nodes with empty/whitespace-only characters', () => {
    const emptyText: FigmaNode = {
      id: 'text-1',
      name: 'Label',
      type: 'TEXT',
      characters: '   ',
      absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 20 },
    };
    const { candidates } = extractNodes(frame([emptyText]));
    expect(candidates).toHaveLength(0);
  });

  it('throws a clear error when the root has no absoluteBoundingBox', () => {
    const rootNoBBox: FigmaNode = { id: 'root', name: 'Broken', type: 'FRAME' };
    expect(() => extractNodes(rootNoBBox)).toThrow(/absoluteBoundingBox/);
  });

  describe('repeated-structure collapse', () => {
    const instanceRow = (id: string, y: number, cid = 'comp-1', overrides: Partial<FigmaNode> = {}): FigmaNode => ({
      id,
      name: 'ListItem',
      type: 'INSTANCE',
      componentId: cid,
      absoluteBoundingBox: { x: 100, y, width: 800, height: 64 },
      children: [
        {
          id: `${id}-label`,
          name: 'Label',
          type: 'TEXT',
          characters: `content of ${id}`,
          absoluteBoundingBox: { x: 110, y: y + 20, width: 200, height: 24 },
        },
      ],
      ...overrides,
    });

    it('collapses >=3 vertically stacked same-component instances to the top representative', () => {
      const { candidates } = extractNodes(frame([instanceRow('r1', 100), instanceRow('r2', 164), instanceRow('r3', 228)]));
      const reps = candidates.filter((c) => !c.collapsed);
      const collapsed = candidates.filter((c) => c.collapsed);
      // Representative + its TEXT child + 2 collapsed members (their subtrees skipped).
      expect(reps.map((c) => c.figmaNodeId).sort()).toEqual(['r1', 'r1-label']);
      expect(collapsed.map((c) => c.figmaNodeId).sort()).toEqual(['r2', 'r3']);
      expect(collapsed.every((c) => c.collapsedIntoFigmaId === 'r1')).toBe(true);
      expect(candidates.find((c) => c.figmaNodeId === 'r2-label')).toBeUndefined();
    });

    it('does not collapse below the repetition threshold (2 members)', () => {
      const { candidates } = extractNodes(frame([instanceRow('r1', 100), instanceRow('r2', 164)]));
      expect(candidates.filter((c) => c.collapsed)).toHaveLength(0);
    });

    it('does not collapse horizontal runs of the same component (distinct columns)', () => {
      const cells = [0, 1, 2, 3].map((i) =>
        instanceRow(`c${i}`, 100, 'cell-comp', {
          name: 'Cell',
          absoluteBoundingBox: { x: 100 + i * 200, y: 100, width: 200, height: 64 },
        }),
      );
      const { candidates } = extractNodes(frame(cells));
      expect(candidates.filter((c) => c.collapsed)).toHaveLength(0);
    });

    it('collapses same-named FRAME siblings (detached rows carry no componentId)', () => {
      const frameRow = (id: string, y: number): FigmaNode => ({
        id,
        name: 'Table/Row',
        type: 'FRAME',
        absoluteBoundingBox: { x: 100, y, width: 800, height: 64 },
      });
      const { candidates } = extractNodes(frame([frameRow('f1', 100), frameRow('f2', 164), frameRow('f3', 228)]));
      const collapsed = candidates.filter((c) => c.collapsed);
      expect(collapsed.map((c) => c.figmaNodeId).sort()).toEqual(['f2', 'f3']);
      expect(collapsed.every((c) => c.collapsedIntoFigmaId === 'f1')).toBe(true);
    });

    it('does not group same-named siblings whose heights differ (not a uniform record list)', () => {
      const section = (id: string, y: number, height: number): FigmaNode => ({
        id,
        name: 'Section',
        type: 'FRAME',
        absoluteBoundingBox: { x: 100, y, width: 800, height },
      });
      const { candidates } = extractNodes(frame([section('s1', 100, 60), section('s2', 160, 120), section('s3', 280, 90)]));
      expect(candidates.filter((c) => c.collapsed)).toHaveLength(0);
    });

    it('does not mix different components that happen to stack vertically', () => {
      const { candidates } = extractNodes(
        frame([instanceRow('a1', 100, 'comp-a'), instanceRow('a2', 164, 'comp-b'), instanceRow('a3', 228, 'comp-c')]),
      );
      expect(candidates.filter((c) => c.collapsed)).toHaveLength(0);
    });
  });
});

describe('extractNodes hidden layers', () => {
  const box = (x: number, y: number) => ({ x, y, width: 100, height: 20 });
  const frame = (children: FigmaNode[]): FigmaNode => ({
    id: '0:1', name: 'Screen', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1000, height: 1000 }, children,
  });
  const text = (id: string, extra: Partial<FigmaNode> = {}): FigmaNode => ({
    id, name: id, type: 'TEXT', characters: `text ${id}`, absoluteBoundingBox: box(10, Number(id.split(':')[1]) * 30), ...extra,
  });

  it('drops a layer the designer hid', () => {
    const { candidates } = extractNodes(frame([text('1:1'), text('1:2', { visible: false })]));
    expect(candidates.map((c) => c.figmaNodeId)).toEqual(['1:1']);
  });

  it('drops every descendant of a hidden parent, since none of it renders', () => {
    const group: FigmaNode = { id: '2:1', name: 'Group', type: 'GROUP', visible: false, children: [text('2:2'), text('2:3')] };
    const { candidates, totalNodes } = extractNodes(frame([text('1:1'), group]));
    expect(candidates.map((c) => c.figmaNodeId)).toEqual(['1:1']);
    expect(totalNodes).toBe(2);
  });

  it('keeps a layer whose visible flag is absent or true', () => {
    const { candidates } = extractNodes(frame([text('1:1'), text('1:2', { visible: true })]));
    expect(candidates.map((c) => c.figmaNodeId).sort()).toEqual(['1:1', '1:2']);
  });
});
