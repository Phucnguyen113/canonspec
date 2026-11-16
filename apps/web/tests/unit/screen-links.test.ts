// Where a screen's links go: the Curate | View switch on screen pages, and the two links on a
// screen-list row. Kept pure so the decisions are tested here rather than read off markup.
import { describe, expect, it } from 'vitest';
import { screenRowLinks, screenTabs } from '@/lib/screen-links';

const base = '/projects/p1/screens/s1';

describe('screenTabs', () => {
  it('gives an editor both tabs, with only the current one active', () => {
    expect(screenTabs({ projectId: 'p1', screenId: 's1', canEdit: true, active: 'curate' })).toEqual([
      { key: 'curate', href: `${base}/curate`, active: true },
      { key: 'view', href: `${base}/view`, active: false },
    ]);
  });

  it('marks neither tab on a page that is neither', () => {
    expect(screenTabs({ projectId: 'p1', screenId: 's1', canEdit: true, active: null }).map((t) => t.active)).toEqual([false, false]);
  });

  it('gives a reader no switch -- one tab is not a switch', () => {
    expect(screenTabs({ projectId: 'p1', screenId: 's1', canEdit: false, active: 'view' })).toEqual([]);
  });
});

describe('screenRowLinks', () => {
  const row = { projectId: 'p1', screenId: 's1' };

  it('editor, screen with designs and items: opens Curate, offers View', () => {
    expect(screenRowLinks({ ...row, canEdit: true, designCount: 2, nodeCount: 5 })).toEqual({ primary: `${base}/curate`, view: `${base}/view` });
  });

  it('editor, screen without a design: opens import', () => {
    expect(screenRowLinks({ ...row, canEdit: true, designCount: 0, nodeCount: 0 }).primary).toBe(`${base}/import`);
  });

  it('editor, screen with no spec items: no View button', () => {
    expect(screenRowLinks({ ...row, canEdit: true, designCount: 1, nodeCount: 0 }).view).toBeNull();
  });

  it('reader: the row itself opens View, so no separate button', () => {
    expect(screenRowLinks({ ...row, canEdit: false, designCount: 1, nodeCount: 5 })).toEqual({ primary: `${base}/view`, view: null });
  });
});
