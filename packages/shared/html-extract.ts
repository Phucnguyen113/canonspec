// Rendered-HTML DOM elements -> candidate spec-nodes, same ExtractedNode shape the Figma
// extractor (extract.ts) produces. Pure: the server renders the page in Chromium and collects
// HtmlRawElement[]; this turns them into candidates (infer type, drop noise, bbox%, badge,
// nesting hint).
import { area, overlapRatio, type ExtractedNode } from './extract';
import { ITEM_TYPES, type BBoxPercent, type ItemType } from './specbundle.schema';

// CSS px, page coordinates.
export interface HtmlRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HtmlRawElement {
  path: string;
  tag: string;
  role: string | null;
  inputType: string | null;
  hasHref: boolean;
  directText: string;
  // Whole subtree text, placeholder and value: only feed contentSig (never shown).
  fullText: string;
  placeholder: string | null;
  value: string | null;
  // Valid data-spec-id (HTML_SPEC_ID_RE) -> stable candidate id; invalid is treated as absent.
  specId: string | null;
  ariaLabel: string | null;
  specName: string | null;
  specType: string | null;
  rect: HtmlRect;
  visible: boolean;
  ignored: boolean;
  docOrder: number;
}

export const HTML_MAX_CANDIDATES = 500;
const NAME_MAX = 200;
const TEXT_MAX = 2000;
export const HTML_SPEC_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SIG_SEP = '\u241f';
const NEST_MIN_OVERLAP = 0.85;

function isKnownType(s: string | null): s is ItemType {
  return s !== null && (ITEM_TYPES as string[]).includes(s);
}

// Type inferred from tag/role/input type alone (ignores specType).
function inferItemType(el: HtmlRawElement): ItemType | null {
  const tag = el.tag.toLowerCase();
  const role = el.role?.toLowerCase() ?? null;
  if (role === 'tab') return 'Tab';
  if (role === 'switch') return 'Switch';
  if (tag === 'button' || role === 'button') return 'Button';
  if (tag === 'a' && el.hasHref) return 'Link';
  if (tag === 'input') {
    switch (el.inputType?.toLowerCase()) {
      case 'checkbox':
        return 'Checkbox';
      case 'radio':
        return 'Radio';
      case 'date':
      case 'datetime-local':
        return 'Datepicker';
      default:
        return 'Textbox';
    }
  }
  if (tag === 'textarea') return 'Textbox';
  if (tag === 'select') return 'Dropdown';
  if (tag === 'img') return 'Image';
  if (tag === 'svg') return 'Icon';
  if (el.directText.trim()) return 'Text';
  return null;
}

// A valid specType always wins; an unknown one is ignored here (extractHtmlCandidates reports it).
export function htmlItemType(el: HtmlRawElement): ItemType | null {
  return isKnownType(el.specType) ? el.specType : inferItemType(el);
}

const norm = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
export const normHtmlText = norm;

// Changes when the element's visible content changes; whitespace-insensitive.
export function htmlContentSig(el: HtmlRawElement): string {
  return [norm(el.fullText).slice(0, TEXT_MAX), norm(el.placeholder), norm(el.value), norm(el.ariaLabel)].join(SIG_SEP);
}

/** What a person would read on the element, from its signature: the whole subtree text, else
 * the placeholder, value or aria-label; null when all are empty. */
export function htmlSigDisplayText(sig: string): string | null {
  return sig.split(SIG_SEP).find((part) => part !== '') ?? null;
}

function validSpecId(el: HtmlRawElement): string | null {
  return el.specId !== null && HTML_SPEC_ID_RE.test(el.specId) ? el.specId : null;
}

const nodeId = (el: HtmlRawElement): string => {
  const id = validSpecId(el);
  return id ? `html:node:${id}` : `html:${el.path}`;
};

function intersects(a: HtmlRect, b: HtmlRect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function extractHtmlCandidates(
  elements: readonly HtmlRawElement[],
  section: HtmlRect,
): {
  candidates: ExtractedNode[];
  truncated: boolean;
  unknownSpecTypes: string[];
  duplicateSpecIds: string[];
  droppedSpecIds: { specId: string; reason: 'hidden' | 'outside' | 'ignored' | 'truncated' }[];
} {
  const unknown = new Set<string>();
  const duplicates = new Set<string>();
  const dropped: { specId: string; reason: 'hidden' | 'outside' | 'ignored' | 'truncated' }[] = [];
  const seen = new Set<string>();
  const kept: { el: HtmlRawElement; type: ItemType; pct: BBoxPercent }[] = [];

  for (const el of elements) {
    if (el.specType && !isKnownType(el.specType)) unknown.add(el.specType);
    const specId = validSpecId(el);
    if (!el.visible || el.rect.w <= 0 || el.rect.h <= 0) {
      if (specId) dropped.push({ specId, reason: 'hidden' });
      continue;
    }
    if (el.ignored) {
      if (specId) dropped.push({ specId, reason: 'ignored' });
      continue;
    }
    if (!intersects(el.rect, section)) {
      if (specId) dropped.push({ specId, reason: 'outside' });
      continue;
    }
    const type = htmlItemType(el) ?? (specId ? 'Other' : null);
    if (!type) continue;
    if (specId) {
      if (seen.has(specId)) {
        duplicates.add(specId);
        continue;
      }
      seen.add(specId);
    }
    kept.push({
      el,
      type,
      pct: {
        x: (el.rect.x - section.x) / section.w,
        y: (el.rect.y - section.y) / section.h,
        w: el.rect.w / section.w,
        h: el.rect.h / section.h,
      },
    });
  }

  // Reading order: top-to-bottom, then left-to-right (docOrder as a stable final tiebreak).
  kept.sort((a, b) => a.pct.y - b.pct.y || a.pct.x - b.pct.x || a.el.docOrder - b.el.docOrder);
  const truncated = kept.length > HTML_MAX_CANDIDATES;
  const items = truncated ? kept.slice(0, HTML_MAX_CANDIDATES) : kept;
  if (truncated) {
    for (const c of kept.slice(HTML_MAX_CANDIDATES)) {
      const id = validSpecId(c.el);
      if (id) dropped.push({ specId: id, reason: 'truncated' });
    }
  }

  const candidates: ExtractedNode[] = items.map((c, i) => {
    // Nearest enclosing candidate: smallest strictly-larger one overlapping >= 85%.
    const enclosing = items
      .filter((o) => o !== c && area(o.pct) > area(c.pct) && overlapRatio(c.pct, o.pct) >= NEST_MIN_OVERLAP)
      .sort((a, b) => area(a.pct) - area(b.pct))[0];
    const text = c.el.directText.trim();
    return {
      figmaNodeId: nodeId(c.el),
      // Trimmed first, so a whitespace-only hint does not win over the text.
      figmaName: (c.el.specName?.trim() || c.el.ariaLabel?.trim() || text || c.el.tag).slice(0, NAME_MAX),
      bbox: c.pct,
      zOrder: c.el.docOrder,
      badge: i + 1,
      itemType: c.type,
      textContent: text ? text.slice(0, TEXT_MAX) : undefined,
      nestedInFigmaId: enclosing ? nodeId(enclosing.el) : undefined,
      contentSig: validSpecId(c.el) ? htmlContentSig(c.el) : undefined,
    };
  });

  return {
    candidates,
    truncated,
    unknownSpecTypes: [...unknown],
    duplicateSpecIds: [...duplicates],
    droppedSpecIds: dropped,
  };
}
