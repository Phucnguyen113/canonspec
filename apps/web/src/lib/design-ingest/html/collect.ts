// The in-page half of an HTML render: checks that the live page still has the sections the file
// declares, then walks one [data-design] section (or the whole page) and returns its elements as
// HtmlRawElement[] for extractHtmlCandidates (@screen-spec/shared).
//
// COLLECTOR_SOURCE is plain JavaScript in a string, never a function's toString(): build tools
// rewrite functions (esbuild's keepNames adds __name() calls, minifiers rename), and source that
// references anything outside itself breaks once it runs in the page. render.ts evaluates it in an
// isolated world, which has its own JS globals and DOM wrappers: page scripts cannot patch
// getBoundingClientRect, String.prototype.slice or anything else it calls. What it returns is
// still validated in Node (raw-schema.ts), as the spec requires.
import type { HtmlRawElement, HtmlRect } from '@screen-spec/shared';

export interface CollectInput {
  /** Position among the page's [data-design] elements in document order; null = whole page. */
  index: number | null;
  /** The label the file gives that section (`data-design` trimmed, or `Design <n>`). */
  label: string;
  /** [data-design] elements in the file as parsed, before any script ran. */
  sectionCount: number;
  /** Collect at most this many + 1, so the caller can tell "too many" from "exactly the limit". */
  maxElements: number;
  /** Stop once the strings collected (text, attributes, paths) pass this many characters. */
  maxChars: number;
  /** Elements deeper than this below the root are not walked. */
  maxDepth: number;
  textMax: number;
  nameMax: number;
  tagMax: number;
}

export interface CollectOutput {
  /** Page CSS px; `{0,0,0,0}` when the section does not exist. */
  rect: HtmlRect;
  /** `path` = element-child index path from the root (the root itself is not listed). */
  elements: HtmlRawElement[];
  /** Why the live page no longer matches the file (nothing is collected then), or null. */
  problem: string | null;
}

/** A function expression: `(${COLLECTOR_SOURCE})(${JSON.stringify(input)})` → CollectOutput. */
export const COLLECTOR_SOURCE = String.raw`function (input) {
  var empty = { x: 0, y: 0, w: 0, h: 0 };
  var fail = function (problem) { return { rect: empty, elements: [], problem: problem }; };
  var sections = document.querySelectorAll('[data-design]');
  if (sections.length !== input.sectionCount) {
    return fail('the page has ' + sections.length + ' [data-design] sections once its scripts ran, the file has ' + input.sectionCount);
  }
  var root;
  if (input.index === null) {
    root = document.documentElement;
  } else {
    root = sections[input.index] || null;
    if (!root) return { rect: empty, elements: [], problem: null };
    var label = (root.getAttribute('data-design') || '').trim() || 'Design ' + (input.index + 1);
    if (label !== input.label) {
      return fail('section ' + (input.index + 1) + ' is "' + label.slice(0, 100) + '" once the page scripts ran, the file has "' + input.label.slice(0, 100) + '"');
    }
    var parent = root.parentElement;
    if ((parent && parent.closest('[data-design]')) || root.querySelector('[data-design]')) {
      return fail('section "' + input.label.slice(0, 100) + '" is nested with another [data-design] section once the page scripts ran');
    }
  }

  var scrollX = window.scrollX;
  var scrollY = window.scrollY;
  var pageRect = function (el) {
    var r = el.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
  };
  var rect = input.index === null ? { x: 0, y: 0, w: root.scrollWidth, h: root.scrollHeight } : pageRect(root);

  // Never rendered, or not UI: skipped, but they keep their place in the index path.
  var skipped = { script: 1, style: 1, template: 1, noscript: 1, head: 1, meta: 1, link: 1, title: 1, base: 1 };
  var attr = function (el, name) {
    var value = el.getAttribute(name);
    return value === null ? null : value.slice(0, input.nameMax);
  };
  var ownText = function (el) {
    var text = '';
    var nodes = el.childNodes;
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].nodeType !== 3) continue;
      text += nodes[i].data;
      if (text.length > input.textMax * 4) break; // enough to fill textMax after collapsing
    }
    return text.replace(/\s+/g, ' ').trim().slice(0, input.textMax);
  };
  var chars = 0;
  var count = function (value) { if (value !== null) chars += value.length; return value; };

  var elements = [];
  // Depth-first, document order: children pushed in reverse so the first child pops first.
  var stack = [];
  var pushChildren = function (parent, prefix, depth) {
    if (depth > input.maxDepth) return;
    var children = parent.children;
    for (var i = children.length - 1; i >= 0; i--) {
      stack.push({ el: children[i], path: prefix === '' ? String(i) : prefix + '.' + i, depth: depth });
    }
  };
  pushChildren(root, '', 1);

  while (stack.length > 0 && elements.length <= input.maxElements && chars <= input.maxChars) {
    var item = stack.pop();
    var el = item.el;
    var tag = String(el.localName).toLowerCase().slice(0, input.tagMax);
    if (skipped[tag] === 1) continue;
    // innerText, placeholder and value are read only for elements that carry a data-spec-id: an
    // ancestor's innerText repeats its descendants' text, and reading it everywhere is costly.
    var specId = attr(el, 'data-spec-id');
    elements.push({
      path: count(item.path),
      tag: count(tag),
      role: count(attr(el, 'role')),
      inputType: count(tag === 'input' ? String(el.type).slice(0, input.nameMax) : null),
      hasHref: tag === 'a' && el.hasAttribute('href'),
      directText: count(ownText(el)),
      fullText: count(specId === null || typeof el.innerText !== 'string' ? '' : el.innerText.slice(0, input.textMax)),
      placeholder: count(specId === null ? null : attr(el, 'placeholder')),
      value: count(specId !== null && (tag === 'input' || tag === 'textarea' || tag === 'select') ? String(el.value).slice(0, input.textMax) : null),
      specId: count(specId),
      ariaLabel: count(attr(el, 'aria-label')),
      specName: count(attr(el, 'data-spec-name')),
      specType: count(attr(el, 'data-spec-type')),
      rect: pageRect(el),
      visible: typeof el.checkVisibility === 'function' ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true,
      ignored: el.closest('[data-spec-ignore]') !== null,
      docOrder: elements.length
    });
    // An svg is one Icon; its shapes are not UI elements of their own.
    if (tag !== 'svg') pushChildren(el, item.path, item.depth + 1);
  }
  return { rect: rect, elements: elements, problem: null };
}`;
