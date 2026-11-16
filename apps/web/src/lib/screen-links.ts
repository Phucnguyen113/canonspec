// Where a screen's links go. Curate and View are the two pages an editor moves between while
// working on a screen, so every screen page carries a switch between them, and the screen list
// offers View next to the row's own link (which opens Curate for an editor).

export type ScreenTabKey = 'curate' | 'view';

export interface ScreenTab {
  key: ScreenTabKey;
  href: string;
  active: boolean;
}

function screenBase(projectId: string, screenId: string): string {
  return `/projects/${projectId}/screens/${screenId}`;
}

/** The Curate | View switch. Empty for a reader: without Curate there is nothing to switch to. */
export function screenTabs(input: { projectId: string; screenId: string; canEdit: boolean; active: ScreenTabKey | null }): ScreenTab[] {
  if (!input.canEdit) return [];
  const base = screenBase(input.projectId, input.screenId);
  return (['curate', 'view'] as const).map((key) => ({ key, href: `${base}/${key}`, active: input.active === key }));
}

/**
 * A screen-list row: where the row itself goes, and the separate View link (null when the row
 * already opens View, or when there is no spec item to present -- the old ⋯ menu's rule).
 */
export function screenRowLinks(input: { projectId: string; screenId: string; canEdit: boolean; designCount: number; nodeCount: number }): { primary: string; view: string | null } {
  const base = screenBase(input.projectId, input.screenId);
  if (!input.canEdit) return { primary: `${base}/view`, view: null };
  return {
    primary: input.designCount > 0 ? `${base}/curate` : `${base}/import`,
    view: input.nodeCount > 0 ? `${base}/view` : null,
  };
}
