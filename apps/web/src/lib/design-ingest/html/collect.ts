// The in-page half of an HTML render: walks one [data-design] section (or the whole page) and
// returns its elements as HtmlRawElement[] for extractHtmlCandidates (@screen-spec/shared).
//
// collectElements is never called in Node. render.ts sends its source text to the page and runs
// it in an isolated world, so it must stay self-contained: no imports, no references to
// anything outside its own body (bundlers would rename them), plain DOM APIs only. The caps
// arrive as an argument for the same reason.
//
// The isolated world has its own JS globals and DOM wrappers: page scripts cannot patch
// getBoundingClientRect, String.prototype.slice or anything else this function calls. What it
// returns is still validated in Node (raw-schema.ts), as the spec requires.
import type { HtmlRawElement, HtmlRect } from '@screen-spec/shared';

export interface CollectCaps {
  /** Collect at most this many + 1, so the caller can tell "too many" from "exactly the limit". */
  maxElements: number;
  /** Elements deeper than this below the root are not walked. */
  maxDepth: number;
  textMax: number;
  nameMax: number;
  tagMax: number;
}

/** The default caps mirror limits.ts / raw-schema.ts; render.ts passes them from there.
 * `sectionIndex` = position among the page's [data-design] elements in document order; `null` =
 * the whole page (`document.documentElement`, rect `{0, 0, scrollWidth, scrollHeight}`). A
 * section that does not exist comes back as an empty rect. Rects are page CSS px. `path` is the
 * element-child index path from the root (the root itself is not listed). */
export function collectElements(
  sectionIndex: number | null,
  caps: CollectCaps = { maxElements: 20_000, maxDepth: 256, textMax: 2000, nameMax: 200, tagMax: 64 },
): { rect: HtmlRect; elements: HtmlRawElement[] } {
  const root: Element | null =
    sectionIndex === null ? document.documentElement : (document.querySelectorAll('[data-design]')[sectionIndex] ?? null);
  if (!root) return { rect: { x: 0, y: 0, w: 0, h: 0 }, elements: [] };

  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const pageRect = (el: Element): HtmlRect => {
    const r = el.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
  };
  const rect = sectionIndex === null ? { x: 0, y: 0, w: root.scrollWidth, h: root.scrollHeight } : pageRect(root);

  // Never rendered, or not UI: skipped, but they keep their place in the index path.
  const skipped = new Set(['script', 'style', 'template', 'noscript', 'head', 'meta', 'link', 'title', 'base']);
  const attr = (el: Element, name: string): string | null => {
    const value = el.getAttribute(name);
    return value === null ? null : value.slice(0, caps.nameMax);
  };
  const ownText = (el: Element): string => {
    let text = '';
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType !== 3) continue;
      text += (node as Text).data;
      if (text.length > caps.textMax * 4) break; // enough to fill textMax after collapsing
    }
    return text.replace(/\s+/g, ' ').trim().slice(0, caps.textMax);
  };

  const elements: HtmlRawElement[] = [];
  // Depth-first, document order: children pushed in reverse so the first child pops first.
  const stack: { el: Element; path: string; depth: number }[] = [];
  const pushChildren = (parent: Element, prefix: string, depth: number) => {
    if (depth > caps.maxDepth) return;
    const children = parent.children;
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push({ el: children[i], path: prefix === '' ? String(i) : `${prefix}.${i}`, depth });
    }
  };
  pushChildren(root, '', 1);

  while (stack.length > 0 && elements.length <= caps.maxElements) {
    const { el, path, depth } = stack.pop()!;
    const tag = el.localName.toLowerCase().slice(0, caps.tagMax);
    if (skipped.has(tag)) continue;
    const visible =
      typeof el.checkVisibility === 'function' ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true;
    elements.push({
      path,
      tag,
      role: attr(el, 'role'),
      inputType: tag === 'input' ? String((el as HTMLInputElement).type).slice(0, caps.nameMax) : null,
      hasHref: tag === 'a' && el.hasAttribute('href'),
      directText: ownText(el),
      ariaLabel: attr(el, 'aria-label'),
      specName: attr(el, 'data-spec-name'),
      specType: attr(el, 'data-spec-type'),
      rect: pageRect(el),
      visible,
      ignored: el.closest('[data-spec-ignore]') !== null,
      docOrder: elements.length,
    });
    // An svg is one Icon; its shapes are not UI elements of their own.
    if (tag !== 'svg') pushChildren(el, path, depth + 1);
  }
  return { rect, elements };
}
