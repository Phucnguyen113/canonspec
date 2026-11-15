// Diff of two design revisions' element pools. Only elements with stable ids are compared:
// Figma node ids and html:node:<data-spec-id>. Positional html:<path> ids are reissued on every
// upload, so they are counted as uncomparable and never reported as added, removed or unchanged.
import type { BBoxPercent } from './specbundle.schema';
import { htmlSigDisplayText, normHtmlText } from './html-extract';
import { isPositionalHtmlId } from './reconcile-html';

/** How far (CSS px) an edge may shift before the element counts as moved. */
export const DESIGN_MOVE_THRESHOLD_PX = 4;
/** Image px per CSS px of a stored design image: HTML renders at device scale 2 (web
 * HTML_DEVICE_SCALE), Figma REST imports and the Figma plugin export at scale 2. Image uploads have
 * no element pool, so they never reach the move check. */
export const DESIGN_IMAGE_SCALE = 2;

export interface RevisionPoolElement {
  figmaNodeId: string;
  figmaName: string;
  itemType: string;
  textContent: string | null;
  contentSig: string | null;
  bbox: BBoxPercent;
}
export interface RevisionSide {
  width: number;
  height: number;
  pool: RevisionPoolElement[];
}
export type DesignChangeKind = 'added' | 'removed' | 'textChanged' | 'typeChanged' | 'moved';
export interface DesignChangeFacts {
  text: string | null;
  itemType: string;
  bbox: BBoxPercent;
}
export interface DesignChange {
  figmaNodeId: string;
  kinds: DesignChangeKind[];
  name: string;
  before?: DesignChangeFacts;
  after?: DesignChangeFacts;
}
export interface DesignRevisionDiff {
  changes: DesignChange[];
  counts: Record<DesignChangeKind, number>;
  uncomparable: { from: number; to: number };
}

function facts(e: RevisionPoolElement): DesignChangeFacts {
  const text = e.contentSig !== null ? htmlSigDisplayText(e.contentSig) : e.textContent;
  return { text, itemType: e.itemType, bbox: e.bbox };
}

// Same semantics as reconcile-html's unchanged(): both signatures present -> compare them;
// otherwise compare the normalized direct text.
function textChanged(a: RevisionPoolElement, b: RevisionPoolElement): boolean {
  if (a.contentSig !== null && b.contentSig !== null) return a.contentSig !== b.contentSig;
  return normHtmlText(a.textContent) !== normHtmlText(b.textContent);
}

/** The bbox's edges in CSS px: the fraction times the image size, over the image scale. */
function edges(b: BBoxPercent, side: RevisionSide): number[] {
  const w = side.width / DESIGN_IMAGE_SCALE;
  const h = side.height / DESIGN_IMAGE_SCALE;
  const x = b.x * w;
  const y = b.y * h;
  return [x, y, x + b.w * w, y + b.h * h];
}

function moved(a: RevisionPoolElement, from: RevisionSide, b: RevisionPoolElement, to: RevisionSide): boolean {
  const ea = edges(a.bbox, from);
  const eb = edges(b.bbox, to);
  return ea.some((v, i) => Math.abs(v - eb[i]) > DESIGN_MOVE_THRESHOLD_PX);
}

const reading = (a: RevisionPoolElement, b: RevisionPoolElement) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x;

export function diffDesignRevisions(from: RevisionSide, to: RevisionSide): DesignRevisionDiff {
  const stable = (s: RevisionSide) => s.pool.filter((e) => !isPositionalHtmlId(e.figmaNodeId));
  const fromStable = stable(from);
  const toStable = stable(to);
  const fromById = new Map(fromStable.map((e) => [e.figmaNodeId, e]));
  const toIds = new Set(toStable.map((e) => e.figmaNodeId));

  const changes: DesignChange[] = [];
  for (const after of [...toStable].sort(reading)) {
    const before = fromById.get(after.figmaNodeId);
    if (!before) {
      changes.push({ figmaNodeId: after.figmaNodeId, kinds: ['added'], name: after.figmaName, after: facts(after) });
      continue;
    }
    const kinds: DesignChangeKind[] = [];
    if (textChanged(before, after)) kinds.push('textChanged');
    if (before.itemType !== after.itemType) kinds.push('typeChanged');
    if (moved(before, from, after, to)) kinds.push('moved');
    if (kinds.length === 0) continue;
    changes.push({
      figmaNodeId: after.figmaNodeId,
      kinds,
      name: after.figmaName || before.figmaName,
      before: facts(before),
      after: facts(after),
    });
  }
  for (const before of [...fromStable].sort(reading)) {
    if (toIds.has(before.figmaNodeId)) continue;
    changes.push({ figmaNodeId: before.figmaNodeId, kinds: ['removed'], name: before.figmaName, before: facts(before) });
  }

  const counts: Record<DesignChangeKind, number> = { added: 0, removed: 0, textChanged: 0, typeChanged: 0, moved: 0 };
  for (const c of changes) for (const k of c.kinds) counts[k]++;

  return {
    changes,
    counts,
    uncomparable: { from: from.pool.length - fromStable.length, to: to.pool.length - toStable.length },
  };
}
