// Layer 1 of the HTML design security model (spec §4): a static scan of the uploaded file before
// it ever reaches Chromium, plus discovery of its [data-design] sections for the upload preview.
//
// Fail-closed by design: anything that looks like it could load a resource, run fetched code or
// leave the page is a violation, and a clean file that trips a heuristic is an acceptable cost.
// It is a heuristic (obfuscated code can slip past it), which is why the browser layers never rely
// on it having run. Every violation's `detail` says what was found AND how to fix it: agents read
// it to repair their HTML. Pure: no I/O, no config reads (the caller passes the allowlist).
import { defaultTreeAdapter, parse, type DefaultTreeAdapterMap, type DefaultTreeAdapterTypes as T } from 'parse5';
import { HTML_SPEC_ID_RE } from '@screen-spec/shared';
import {
  capLabel,
  HTML_MAX_BYTES,
  HTML_MAX_DEPTH,
  HTML_MAX_ELEMENTS,
  HTML_MAX_SECTIONS,
  HTML_MAX_VIOLATIONS,
  HTML_MAX_WARNINGS,
  HTML_WIDTH_MAX,
  HTML_WIDTH_MIN,
} from './limits';

export type HtmlViolationRule =
  | 'not_utf8'
  | 'too_large'
  | 'empty'
  | 'forbidden_tag'
  | 'forbidden_url'
  | 'forbidden_script_src'
  | 'forbidden_script_api'
  | 'nested_design'
  | 'bad_spec_id'
  | 'duplicate_spec_id'
  | 'too_many_sections'
  | 'too_many_elements'
  | 'too_deep';

export type HtmlViolation = { rule: HtmlViolationRule; line: number | null; detail: string };
export type HtmlSectionInfo = { index: number; label: string; width: number | null };
export type HtmlAnalysis =
  | {
      ok: true;
      html: string;
      /** Labels capped at HTML_LABEL_MAX: what is stored, shown and matched by the MCP tool. */
      sections: HtmlSectionInfo[];
      /** The exact label of each section (same order), for the renderer's check that page scripts
       * did not relabel it. Never sent to a client. */
      renderLabels: string[];
      wholePage: boolean;
      /** Every valid data-spec-id in the file (all sections), deduplicated, in file order. */
      specIds: string[];
      title: string | null;
      warnings: string[];
    }
  | { ok: false; violations: HtmlViolation[] };

export function analyzeHtml(bytes: Buffer, opts: { allowedHosts: readonly string[] }): HtmlAnalysis {
  if (bytes.length > HTML_MAX_BYTES) {
    const mb = (bytes.length / 1024 / 1024).toFixed(1);
    return fail({
      rule: 'too_large',
      line: null,
      detail: `The file is ${mb} MB; the limit is ${HTML_MAX_BYTES / 1024 / 1024} MB. Shrink inline data: images or split the designs into several files.`,
    });
  }
  let html: string;
  try {
    // Strips a UTF-8 BOM (ignoreBOM defaults to false).
    html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return fail({ rule: 'not_utf8', line: null, detail: 'The file is not valid UTF-8. Save it as UTF-8 (and declare <meta charset="utf-8">).' });
  }

  const parsed = parseGuarded(html);
  if ('violation' in parsed) return fail(parsed.violation);

  const scan = new Scanner(opts.allowedHosts);
  scan.walk(parsed.document);
  if (isEmpty(parsed.document)) {
    scan.violation({ rule: 'empty', line: null, detail: 'The page has no visible content. Put the design inside <body>.' });
  }
  if (scan.violations.length > 0) return { ok: false, violations: scan.violations };

  const fullTitle = documentTitle(parsed.document);
  const title = fullTitle === null ? null : capLabel(fullTitle);
  const wholePage = scan.sections.length === 0;
  const sections = wholePage ? [{ index: 0, label: title ?? '', width: null }] : scan.sections;
  const renderLabels = wholePage ? [fullTitle ?? ''] : scan.renderLabels;
  const warnings = [...duplicateLabelWarnings(sections, wholePage), ...scan.warnings, ...scan.relativeUrlWarnings()];
  return { ok: true, html, sections, renderLabels, wholePage, specIds: [...scan.specIds], title, warnings: warnings.slice(0, HTML_MAX_WARNINGS) };
}

function fail(violation: HtmlViolation): HtmlAnalysis {
  return { ok: false, violations: [violation] };
}

// ---------------------------------------------------------------------------------------------
// Parsing. parse5's tree builder is quadratic in nesting depth (its scope checks walk the stack of
// open elements: 50,000 nested <div>s take ~7s, a 5MB file hours), so the tree adapter aborts the
// parse once the tree is clearly over the limits. The margin keeps the guard from ever deciding a
// borderline file (adoption-agency moves can leave tracked depths slightly stale); the exact
// checks happen in the walk.

const GUARD_DEPTH = HTML_MAX_DEPTH * 2;
const GUARD_ELEMENTS = HTML_MAX_ELEMENTS * 2;

class ParseAbort extends Error {
  constructor(readonly violation: HtmlViolation) {
    super(violation.detail);
  }
}

function parseGuarded(html: string): { document: T.Document } | { violation: HtmlViolation } {
  const depth = new WeakMap<object, number>();
  let elements = 0;
  const track = (parent: T.ParentNode, child: T.ChildNode) => {
    if (!defaultTreeAdapter.isElementNode(child)) return;
    const d = (depth.get(parent) ?? 0) + 1;
    if (d > GUARD_DEPTH) throw new ParseAbort(tooDeep(null));
    depth.set(child, d);
  };
  const treeAdapter: typeof defaultTreeAdapter = {
    ...defaultTreeAdapter,
    createElement(tagName, namespaceURI, attrs) {
      if (++elements > GUARD_ELEMENTS) throw new ParseAbort(tooManyElements(null));
      return defaultTreeAdapter.createElement(tagName, namespaceURI, attrs);
    },
    appendChild(parent, child) {
      track(parent, child);
      defaultTreeAdapter.appendChild(parent, child);
    },
    insertBefore(parent, child, reference) {
      track(parent, child);
      defaultTreeAdapter.insertBefore(parent, child, reference);
    },
    setTemplateContent(template, content) {
      depth.set(content, depth.get(template) ?? 0);
      defaultTreeAdapter.setTemplateContent(template, content);
    },
  };
  try {
    return { document: parse<DefaultTreeAdapterMap>(html, { sourceCodeLocationInfo: true, treeAdapter }) };
  } catch (error) {
    if (error instanceof ParseAbort) return { violation: error.violation };
    throw error;
  }
}

/** How many [data-design] elements the browser finds in `html` before any script runs (template
 * contents excluded, as for querySelectorAll), or null when the file is past the parse guard.
 * The renderer checks the live page against it: scripts may not add, remove or move sections. */
export function designSectionCount(html: string): number | null {
  const parsed = parseGuarded(html);
  if ('violation' in parsed) return null;
  let count = 0;
  const stack: T.ParentNode[] = [parsed.document];
  while (stack.length > 0) {
    for (const child of stack.pop()!.childNodes) {
      if (!defaultTreeAdapter.isElementNode(child)) continue;
      if (attrValue(child, 'data-design') !== null) count++;
      stack.push(child);
    }
  }
  return count;
}

const tooDeep = (line: number | null): HtmlViolation => ({
  rule: 'too_deep',
  line,
  detail: `Elements are nested more than ${HTML_MAX_DEPTH} levels deep. Flatten the markup.`,
});

const tooManyElements = (line: number | null): HtmlViolation => ({
  rule: 'too_many_elements',
  line,
  detail: `The file has more than ${HTML_MAX_ELEMENTS.toLocaleString('en')} elements. Simplify the markup or split the designs into several files.`,
});

// ---------------------------------------------------------------------------------------------
// The walk: one pass over every element, template contents included (a script can clone them).

const FORBIDDEN_TAGS = new Set(['iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'portal', 'fencedframe', 'base']);
// "shortcut icon" (the legacy spelling; rel tokens are checked one by one) and apple-touch-icon
// fetch their href exactly like "icon", which the URL check already covers.
const ALLOWED_LINK_RELS = new Set(['stylesheet', 'preconnect', 'icon', 'shortcut', 'apple-touch-icon']);
// Attributes whose whole value is a URL (srcset-like and ping hold several).
const URL_ATTRS = new Set(['src', 'href', 'xlink:href', 'poster', 'action', 'formaction', 'data', 'background', 'manifest', 'lowsrc', 'dynsrc']);
const SRCSET_ATTRS = new Set(['srcset', 'imagesrcset']);
const LIST_URL_ATTRS = new Set(['ping']);
// SVG animation that sets an href (<set attributeName="href" to="...">) loads whatever it is given.
const SMIL_TAGS = new Set(['set', 'animate']);
const SMIL_VALUE_ATTRS = new Set(['to', 'from', 'by', 'values']);

type Frame = { node: T.ParentNode; depth: number; section: { label: string; line: number | null; key: number } | null; inTemplate: boolean };

class Scanner {
  readonly violations: HtmlViolation[] = [];
  readonly warnings: string[] = [];
  readonly sections: HtmlSectionInfo[] = [];
  /** Exact labels, parallel to `sections`. */
  readonly renderLabels: string[] = [];
  /** Relative URL -> where it was first seen; one warning per distinct URL. */
  private readonly relativeUrls = new Map<string, { where: string; line: number | null }>();
  private readonly allowed: Set<string>;
  private readonly allowedList: string;
  private elements = 0;
  private reportedDepth = false;
  private sectionCount = 0;
  /** Valid data-spec-ids, deduplicated, in file order. */
  readonly specIds = new Set<string>();
  /** section key (null: outside any [data-design], i.e. the whole page) -> id -> first line. */
  private readonly specIdLines = new Map<number | null, Map<string, number | null>>();

  constructor(allowedHosts: readonly string[]) {
    this.allowed = new Set(allowedHosts.map((host) => host.toLowerCase()));
    this.allowedList = allowedHosts.join(', ');
  }

  violation(v: HtmlViolation): void {
    if (this.violations.length < HTML_MAX_VIOLATIONS) this.violations.push(v);
  }

  walk(document: T.Document): void {
    // Explicit stack: depth is bounded by the parse guard, but recursion depth is not ours to spend.
    const stack: Frame[] = [{ node: document, depth: 0, section: null, inTemplate: false }];
    while (stack.length > 0) {
      const frame = stack.pop()!;
      let next = frame;
      if (defaultTreeAdapter.isElementNode(frame.node as T.ChildNode)) {
        next = this.visit(frame.node as T.Element, frame);
      }
      const children: Frame[] = [];
      for (const child of next.node.childNodes) {
        if (defaultTreeAdapter.isElementNode(child)) children.push({ ...next, node: child, depth: next.depth + 1 });
      }
      const content = (next.node as T.Template).content;
      if (next.node.nodeName === 'template' && content) {
        children.push({ ...next, node: content, inTemplate: true });
      }
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    }
  }

  /** Checks one element; returns the frame its children inherit. */
  private visit(el: T.Element, frame: Frame): Frame {
    const line = el.sourceCodeLocation?.startLine ?? null;
    const tag = el.tagName.toLowerCase();

    if (++this.elements === HTML_MAX_ELEMENTS + 1) this.violation(tooManyElements(line));
    if (frame.depth > HTML_MAX_DEPTH && !this.reportedDepth) {
      this.reportedDepth = true;
      this.violation(tooDeep(line));
    }

    this.checkTag(el, tag, line);
    for (const attr of el.attrs) this.checkAttr(el, tag, attr);
    if (tag === 'script') this.checkScript(textOf(el), `<script>`, textLine(el) ?? line);
    if (tag === 'style') this.checkCss(textOf(el), '<style>', textLine(el) ?? line);

    if (frame.inTemplate) return frame;
    const design = attrValue(el, 'data-design');
    if (design === null) {
      this.checkSpecId(el, frame, line);
      return frame;
    }
    const index = this.sectionCount++;
    const exact = design.trim() || `Design ${index + 1}`;
    const label = capLabel(exact);
    if (frame.section) {
      this.violation({
        rule: 'nested_design',
        line,
        detail: `Section "${label}" is inside section "${frame.section.label}"${frame.section.line ? ` (line ${frame.section.line})` : ''}. [data-design] sections cannot be nested: remove data-design from one of them.`,
      });
    }
    if (index === HTML_MAX_SECTIONS) {
      this.violation({
        rule: 'too_many_sections',
        line,
        detail: `The file has more than ${HTML_MAX_SECTIONS} [data-design] sections. Split them into several files.`,
      });
    }
    this.sections.push({ index, label, width: this.sectionWidth(el, label) });
    this.renderLabels.push(exact);
    // A section root's own data-spec-id belongs to its own section, not the parent's.
    const inner = { ...frame, section: { label, line, key: index } };
    this.checkSpecId(el, inner, line);
    return inner;
  }

  /** data-spec-id must be well formed and unique within its section (the whole page is one section). */
  private checkSpecId(el: T.Element, frame: Frame, line: number | null): void {
    const id = attrValue(el, 'data-spec-id');
    if (id === null) return;
    if (!HTML_SPEC_ID_RE.test(id)) {
      this.violation({
        rule: 'bad_spec_id',
        line,
        detail: `data-spec-id="${short(id)}" is not a valid id: use 1 to 64 letters, digits, "_" or "-" (the id of a spec item). Fix or remove the attribute.`,
      });
      return;
    }
    const key = frame.section?.key ?? null;
    let seen = this.specIdLines.get(key);
    if (!seen) this.specIdLines.set(key, (seen = new Map()));
    if (seen.has(id)) {
      const first = seen.get(id);
      this.violation({
        rule: 'duplicate_spec_id',
        line,
        detail: `data-spec-id="${id}" is used twice in the same ${frame.section ? `[data-design] section "${frame.section.label}"` : 'page'}${first && line ? ` (line ${first} and line ${line})` : ''}. Each spec item id may appear once per section: remove it from one element, or give the other element its own id.`,
      });
      return;
    }
    seen.set(id, line);
    this.specIds.add(id);
  }

  private sectionWidth(el: T.Element, label: string): number | null {
    const raw = attrValue(el, 'data-width');
    if (raw === null) return null;
    const width = /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
    if (width >= HTML_WIDTH_MIN && width <= HTML_WIDTH_MAX) return width;
    this.warnings.push(
      `Section "${label}": data-width="${raw}" is not a whole number between ${HTML_WIDTH_MIN} and ${HTML_WIDTH_MAX}; the width chosen in the form is used instead.`,
    );
    return null;
  }

  private checkTag(el: T.Element, tag: string, line: number | null): void {
    if (FORBIDDEN_TAGS.has(tag)) {
      this.violation({ rule: 'forbidden_tag', line, detail: `<${tag}> is not allowed: designs cannot embed or redirect to other content. Remove the <${tag}> element.` });
      return;
    }
    if (tag === 'meta' && attrValue(el, 'http-equiv')?.trim().toLowerCase() === 'refresh') {
      this.violation({ rule: 'forbidden_tag', line, detail: '<meta http-equiv="refresh"> is not allowed: designs cannot navigate away. Remove it.' });
    }
    if (tag === 'form' && attrValue(el, 'action') !== null) {
      this.violation({ rule: 'forbidden_tag', line, detail: '<form action> is not allowed: designs cannot submit anywhere. Remove the action attribute (a plain <form> is fine).' });
    }
    if (tag === 'link') {
      const rels = (attrValue(el, 'rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const bad = rels.filter((rel) => !ALLOWED_LINK_RELS.has(rel));
      if (rels.length === 0 || bad.length > 0) {
        this.violation({
          rule: 'forbidden_tag',
          line,
          detail: `<link rel="${rels.join(' ')}"> is not allowed: only rel="stylesheet", "preconnect", "icon" (or "shortcut icon") or "apple-touch-icon" may be used. Remove the <link>${bad.length ? ` or the "${bad.join('", "')}" rel` : ''}.`,
        });
      }
    }
  }

  private checkAttr(el: T.Element, tag: string, attr: T.Element['attrs'][number]): void {
    const name = (attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name).toLowerCase();
    const line = attrLine(el, name);
    const where = `<${tag} ${name}>`;
    const value = attr.value;

    if (tag === 'script' && (attr.name.toLowerCase() === 'src' || attr.name.toLowerCase() === 'href')) {
      // Only https on the allowlist: a data:, relative or empty src would bypass the inline scan.
      const isHttps = /^https:/.test(stripForScheme(value));
      if (!isHttps || judgeUrl(value, this.allowed).kind !== 'allowed') {
        this.violation({
          rule: 'forbidden_script_src',
          line,
          detail: `<script ${name}="${short(value)}"> is not allowed: external scripts may only come from https:// on ${this.allowedList}. Load the script from one of those hosts or inline it.`,
        });
      }
      return;
    }
    if (name.startsWith('on')) {
      this.checkScript(value, `the ${name} attribute`, line);
      return;
    }
    if (URL_ATTRS.has(name) || URL_ATTRS.has(attr.name.toLowerCase())) {
      this.checkUrl(value, where, line);
      return;
    }
    if (SRCSET_ATTRS.has(name)) {
      for (const url of srcsetUrls(value)) this.checkUrl(url, where, line);
      return;
    }
    if (LIST_URL_ATTRS.has(name)) {
      for (const url of value.split(/\s+/).filter(Boolean)) this.checkUrl(url, where, line);
      return;
    }
    if (SMIL_TAGS.has(tag) && SMIL_VALUE_ATTRS.has(name) && /^(?:xlink:)?href$/i.test((attrValue(el, 'attributeName') ?? attrValue(el, 'attributename') ?? '').trim())) {
      for (const url of value.split(';')) this.checkUrl(url, where, line);
      return;
    }
    // Any other attribute: a javascript: value (e.g. an SVG animation value) and CSS url()/@import
    // (style, and SVG presentation attributes like mask or fill).
    if (/^(?:javascript|vbscript):/.test(stripForScheme(value))) {
      this.violation({ rule: 'forbidden_url', line, detail: `${where} holds a ${stripForScheme(value).split(':')[0]}: URL. Remove it: designs cannot run code from URLs.` });
      return;
    }
    this.checkCss(value, where, line);
  }

  private checkUrl(raw: string, where: string, line: number | null): void {
    const verdict = judgeUrl(raw, this.allowed);
    if (verdict.kind === 'forbidden') {
      this.violation({
        rule: 'forbidden_url',
        line,
        detail: `${where} points to "${short(raw)}": ${verdict.reason}. Only data: URLs, #fragments and https:// URLs on ${this.allowedList} are allowed: inline the resource as a data: URL or remove it.`,
      });
    } else if (verdict.kind === 'relative' && this.relativeUrls.size < HTML_MAX_WARNINGS && !this.relativeUrls.has(raw)) {
      this.relativeUrls.set(raw, { where, line });
    }
  }

  relativeUrlWarnings(): string[] {
    return [...this.relativeUrls].map(
      ([url, { where, line }]) =>
        `${where}${line ? ` (line ${line})` : ''} uses the relative URL "${short(url)}", which will not load: inline it as a data: URL or use an https:// URL on an allowed host.`,
    );
  }

  private checkCss(text: string, where: string, baseLine: number | null): void {
    const { css, urls } = cssUrls(text);
    const lineOf = lineFinder(baseLine, css);
    for (const { url, index } of urls) this.checkUrl(url, where, lineOf(index));
  }

  private checkScript(text: string, where: string, baseLine: number | null): void {
    const decoded = decodeJsEscapes(text);
    const lineInRaw = lineFinder(baseLine, text);
    const lineInDecoded = lineFinder(baseLine, decoded);
    const found: { what: string; line: number | null }[] = [];
    for (const rule of SCRIPT_RULES) {
      const raw = rule.re.exec(text);
      const dec = raw ? null : rule.re.exec(decoded);
      if (raw) found.push({ what: rule.what, line: lineInRaw(raw.index) });
      else if (dec) found.push({ what: rule.what, line: lineInDecoded(dec.index) });
    }
    if (found.length > 0) {
      found.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
      this.violation({
        rule: 'forbidden_script_api',
        line: found[0].line,
        detail: `${capitalize(where)} uses ${found.map((f) => f.what).join('; ')}. Designs must be static: remove that code (simple UI scripts such as toggling classes are fine).`,
      });
    }
    // Absolute URLs written in a script are checked like attribute URLs (a script could load them).
    const seen = new Set<string>();
    for (const [source, lineOf] of [[text, lineInRaw], [decoded, lineInDecoded]] as const) {
      for (const { url, index } of scriptUrls(source)) {
        if (seen.has(url) || XML_NAMESPACES.has(url)) continue;
        seen.add(url);
        this.checkUrl(url, `A URL in ${where}`, lineOf(index));
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// URLs

type UrlVerdict = { kind: 'allowed' } | { kind: 'relative' } | { kind: 'forbidden'; reason: string };

/** Judges a URL as written in the page. Also used by fetch-allowed.ts on absolute URLs. */
export function judgeUrl(raw: string, allowed: ReadonlySet<string>): UrlVerdict {
  // What a browser does to an attribute URL before parsing it.
  const value = trimControl(raw.replace(/[\t\n\r]/g, ''));
  if (value === '' || value.startsWith('#')) return { kind: 'allowed' };
  if (/^data:/i.test(value)) return { kind: 'allowed' };
  if (/^[\\/]{2}/.test(value)) return { kind: 'forbidden', reason: 'protocol-relative URLs are not allowed (write the full https:// URL)' };
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(value)?.[1].toLowerCase();
  if (!scheme) return { kind: 'relative' };
  if (scheme !== 'https') return { kind: 'forbidden', reason: `${scheme}: URLs are not allowed` };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { kind: 'forbidden', reason: 'the URL cannot be parsed' };
  }
  const host = url.hostname.toLowerCase();
  if (url.username || url.password) return { kind: 'forbidden', reason: 'URLs with credentials are not allowed' };
  if (url.port) return { kind: 'forbidden', reason: 'URLs with an explicit port are not allowed' };
  // The URL parser already normalized 0x7f.1, 2130706433 and the like to dotted IPv4.
  if (host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return { kind: 'forbidden', reason: 'IP addresses are not allowed' };
  if (host === 'localhost' || host.endsWith('.localhost')) return { kind: 'forbidden', reason: 'localhost is not allowed' };
  if (!host.includes('.')) return { kind: 'forbidden', reason: 'hosts without a dot (internal names) are not allowed' };
  if (host.endsWith('.local') || host.endsWith('.internal')) return { kind: 'forbidden', reason: 'internal (.local/.internal) hosts are not allowed' };
  if (!allowed.has(host)) return { kind: 'forbidden', reason: `${host} is not an allowed host` };
  return { kind: 'allowed' };
}

/** Leading/trailing C0 controls and spaces off, by index: a /[\x00-\x20]+$/ regex is quadratic on long inner runs. */
function trimControl(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 0x20) start++;
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end--;
  return value.slice(start, end);
}

/** Lower-cased, with the whitespace/control characters a browser ignores inside a scheme removed. */
function stripForScheme(value: string): string {
  return value.replace(/[\x00-\x20]/g, '').toLowerCase();
}

// HTML's srcset grammar: a URL is a run of non-whitespace (trailing commas end the candidate),
// then descriptors up to the next comma.
function srcsetUrls(value: string): string[] {
  const urls: string[] = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && (/\s/.test(value[i]) || value[i] === ',')) i++;
    const start = i;
    while (i < value.length && !/\s/.test(value[i])) i++;
    let url = value.slice(start, i);
    if (url.endsWith(',')) {
      let end = url.length;
      while (end > 0 && url[end - 1] === ',') end--;
      url = url.slice(0, end);
    } else {
      let parens = 0;
      for (; i < value.length; i++) {
        const c = value[i];
        if (c === '(') parens++;
        else if (c === ')') parens = Math.max(0, parens - 1);
        else if (c === ',' && parens === 0) break;
      }
    }
    if (url) urls.push(url);
  }
  return urls;
}

// ---------------------------------------------------------------------------------------------
// CSS: url(...), @import "..." and image-set("...") anywhere in a stylesheet or attribute.
//
// Tokenizing follows CSS syntax closely enough that this scanner and the browser agree on where
// a url( argument or string ends, and every url( / @import is examined (the search always resumes
// right after the keyword, never after the argument it read). The work stays linear because each
// read is bounded by the next delimiter: an unquoted argument stops at whitespace, ( ) or a quote
// and so never past the next "url("), and a string runs to the next quote of its kind or a
// newline, so strings from different quotes never overlap.

const CSS_SPACE = /[ \t\n\r\f]/;
const CSS_NEWLINE = /[\n\r\f]/;

function cssUrls(text: string): { css: string; urls: { url: string; index: number }[] } {
  // CSS preprocessing turns CRLF, CR and FF into LF; doing the same keeps escapes and strings in step.
  const normalized = text.replace(/\r\n?|\f/g, '\n');
  const { value: css, structural } = decodeCssEscapes(blankCssComments(normalized));
  const lower = asciiLower(structural);
  const found: { url: string; index: number }[] = [];
  for (let at = lower.indexOf('url('); at !== -1; at = lower.indexOf('url(', at + 4)) {
    found.push({ url: readUrlArgument(structural, css, at + 4), index: at });
  }
  for (let at = lower.indexOf('@import'); at !== -1; at = lower.indexOf('@import', at + 7)) {
    const i = skipCssSpace(structural, at + 7);
    if (structural[i] === '"' || structural[i] === "'") found.push({ url: readCssString(structural, css, i).value, index: at });
  }
  // image-set("a.png" 1x, ...): bare strings are URLs too (url() inside is found above). The scan
  // of one image-set( covers every string up to its closing paren (or ; { }), nested image-set(
  // included, so the search resumes after it.
  for (let at = lower.indexOf('image-set('); at !== -1; ) {
    let i = at + 10;
    let depth = 0;
    while (i < structural.length && !';{}'.includes(structural[i])) {
      const c = structural[i];
      if (c === '"' || c === "'") {
        const str = readCssString(structural, css, i);
        found.push({ url: str.value, index: at });
        i = str.end;
        continue;
      }
      if (c === '(') depth++;
      if (c === ')' && depth-- === 0) break;
      i++;
    }
    at = lower.indexOf('image-set(', Math.max(at + 10, i));
  }
  return { css, urls: found.sort((a, b) => a.index - b.index) };
}

function asciiLower(text: string): string {
  // Not toLowerCase(): it can change the length of some non-ASCII text and shift every index.
  return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function skipCssSpace(structural: string, from: number): number {
  let i = from;
  while (i < structural.length && CSS_SPACE.test(structural[i])) i++;
  return i;
}

/** A CSS string starting at its quote; like CSS, it also ends at a newline. */
function readCssString(structural: string, css: string, quoteAt: number): { value: string; end: number } {
  const quote = structural[quoteAt];
  let j = quoteAt + 1;
  while (j < structural.length && structural[j] !== quote && !CSS_NEWLINE.test(structural[j])) j++;
  return { value: css.slice(quoteAt + 1, j), end: j + 1 };
}

/** The argument of url(: a string, or an unquoted run up to where CSS would end or reject it. */
function readUrlArgument(structural: string, css: string, from: number): string {
  const i = skipCssSpace(structural, from);
  if (structural[i] === '"' || structural[i] === "'") return readCssString(structural, css, i).value;
  let j = i;
  while (j < structural.length && !/[ \t\n\r\f)("']/.test(structural[j])) j++;
  return css.slice(i, j);
}

function blankCssComments(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && !CSS_NEWLINE.test(text[j])) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '\\') {
      // An escape outside a string: an escaped quote must not open a string here either.
      out += text.slice(i, i + 2);
      i += 2;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const CSS_ESCAPE = /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|(\r\n|[\n\r\f])|([^]))/g;

/**
 * CSS escapes decoded, as two strings of the same length: `value` holds the real characters (what
 * a URL is judged on); `structural` is what the tokenizer above reads. In it, an escaped
 * character that is not a name character becomes "_", because CSS never treats an escaped quote,
 * paren or space as a delimiter (url(\27 x) is an unquoted URL, not a string), while u\72l( still
 * reads as url(. An escaped newline (a line continuation inside a string) is dropped from both.
 */
function decodeCssEscapes(text: string): { value: string; structural: string } {
  const value: string[] = [];
  const structural: string[] = [];
  let last = 0;
  for (const m of text.matchAll(CSS_ESCAPE)) {
    const plain = text.slice(last, m.index);
    value.push(plain);
    structural.push(plain);
    last = m.index + m[0].length;
    if (m[2] !== undefined) continue;
    let ch: string;
    if (m[1] !== undefined) {
      const code = parseInt(m[1], 16);
      ch = code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\ufffd' : String.fromCodePoint(code);
    } else {
      ch = m[3];
    }
    value.push(ch);
    structural.push(/^[A-Za-z0-9_-]$/.test(ch) || ch.charCodeAt(0) >= 0x80 ? ch : '_'.repeat(ch.length));
  }
  const rest = text.slice(last);
  value.push(rest);
  structural.push(rest);
  return { value: value.join(''), structural: structural.join('') };
}

// ---------------------------------------------------------------------------------------------
// Scripts. Plain, case-sensitive matching on the raw text and on the text with JS escapes decoded
// (so f\u0065tch is still fetch). Deliberately strict: a token inside a comment or string counts.

const DANGEROUS_ELEMENTS = 'iframe|frame|frameset|object|embed|applet|portal|fencedframe|base|script|link|meta';

const SCRIPT_RULES: { re: RegExp; what: string }[] = [
  { re: /fetch/, what: 'fetch (network requests are not allowed)' },
  { re: /XMLHttpRequest/, what: 'XMLHttpRequest (network requests are not allowed)' },
  { re: /WebSocket/, what: 'WebSocket (network connections are not allowed)' },
  { re: /EventSource/, what: 'EventSource (network connections are not allowed)' },
  { re: /RTCPeerConnection/, what: 'RTCPeerConnection (WebRTC is not allowed)' },
  { re: /sendBeacon/, what: 'sendBeacon (network requests are not allowed)' },
  { re: /serviceWorker/, what: 'serviceWorker (service workers are not allowed)' },
  { re: /Worker/, what: 'Worker (workers are not allowed)' },
  { re: /importScripts/, what: 'importScripts (loading code is not allowed)' },
  { re: /\bimport\b/, what: 'import (loading modules is not allowed)' },
  { re: /\beval\b/, what: 'eval (running code from strings is not allowed)' },
  { re: /\bFunction\s*\(/, what: 'Function() (running code from strings is not allowed)' },
  { re: /\.\s*constructor\b|\[\s*['"`]constructor/, what: '.constructor (a way to reach Function, not allowed)' },
  { re: /\bset(?:Timeout|Interval)\s*\(\s*['"`]/, what: 'setTimeout/setInterval with a string (running code from strings is not allowed)' },
  { re: /document\s*\.\s*write/, what: 'document.write (not allowed)' },
  { re: /\b(?:window|self|globalThis|top|parent|frames)\s*\.\s*open\b|(?:^|[^\w$.])open\s*\(/, what: 'window.open (popups are not allowed)' },
  { re: /\blocation\b/, what: 'location (navigation is not allowed)' },
  { re: /atob/, what: 'atob (decoding hidden code is not allowed)' },
  { re: /fromCharCode/, what: 'fromCharCode (building hidden strings is not allowed)' },
  // Bounded: an unbounded [^)]* re-scans to the end of the text from every createElement(.
  { re: new RegExp(`createElement(?:NS)?\\s*\\([^)]{0,200}?['"\`]\\s*(?:${DANGEROUS_ELEMENTS})\\b`, 'i'), what: 'createElement of an embedding element (not allowed)' },
  { re: new RegExp(`<\\s*(?:${DANGEROUS_ELEMENTS})\\b`, 'i'), what: 'markup for an embedding element (not allowed)' },
  { re: /(?:\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]{1,6}\}|[0-7]{1,3})){3,}/, what: 'runs of \\x/\\u escape sequences (looks obfuscated; write plain text)' },
];

// Namespace identifiers, never fetched: a script building SVG (createElementNS, or markup with
// xmlns="http://www.w3.org/2000/svg") is normal in a design.
const XML_NAMESPACES = new Set([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/1999/xhtml',
  'http://www.w3.org/1998/Math/MathML',
]);

const MAX_SCHEME_LENGTH = 32;

/**
 * Every "scheme://rest" in a script. Walks from each "://" (back over at most 32 scheme
 * characters, forward to the end of the URL) and resumes after it, so the work is linear; a
 * backtracking /\b[a-z][a-z0-9+.-]*:\/\//g regex is quadratic on text like "a.a.a.a.".
 * A longer run before "://" keeps only its last 32 characters, which is never "https".
 */
function scriptUrls(text: string): { url: string; index: number }[] {
  const urls: { url: string; index: number }[] = [];
  let from = 0;
  for (let at = text.indexOf('://'); at !== -1; at = text.indexOf('://', from)) {
    let start = at;
    while (start > from && at - start < MAX_SCHEME_LENGTH && /[a-z0-9+.-]/i.test(text[start - 1])) start--;
    while (start < at && !/[a-z]/i.test(text[start])) start++;
    let end = at + 3;
    while (end < text.length && !/[\s'"`<>()\\]/.test(text[end])) end++;
    if (start < at) urls.push({ url: text.slice(start, end), index: start });
    from = end;
  }
  return urls;
}

function decodeJsEscapes(text: string): string {
  return text.replace(
    /\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|u\{([0-9a-fA-F]{1,6})\}|([0-7]{1,3}))/g,
    (m, x: string | undefined, u: string | undefined, braced: string | undefined, octal: string | undefined) => {
      const code = parseInt(x ?? u ?? braced ?? octal!, x || u || braced ? 16 : 8);
      return code <= 0x10ffff ? String.fromCodePoint(code) : m;
    },
  );
}

// ---------------------------------------------------------------------------------------------
// Small helpers

function attrValue(el: T.Element, name: string): string | null {
  return el.attrs.find((a) => !a.prefix && a.name === name)?.value ?? null;
}

function attrLine(el: T.Element, name: string): number | null {
  const loc = el.sourceCodeLocation;
  return loc?.attrs?.[name]?.startLine ?? loc?.startLine ?? null;
}

function textOf(el: T.Element): string {
  return el.childNodes.map((n) => (defaultTreeAdapter.isTextNode(n) ? n.value : '')).join('');
}

function textLine(el: T.Element): number | null {
  const first = el.childNodes.find((n) => defaultTreeAdapter.isTextNode(n));
  return first?.sourceCodeLocation?.startLine ?? null;
}

/** Maps an offset in `text` to a source line; newline offsets are found once, then binary-searched. */
function lineFinder(baseLine: number | null, text: string): (index: number) => number | null {
  if (baseLine === null) return () => null;
  const newlines: number[] = [];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) newlines.push(i);
  return (index) => {
    let lo = 0;
    let hi = newlines.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (newlines[mid] < index) lo = mid + 1;
      else hi = mid;
    }
    return baseLine + lo;
  };
}

function short(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > 120 ? `${flat.slice(0, 117)}...` : flat;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function findElement(root: T.ParentNode, match: (el: T.Element) => boolean): T.Element | null {
  const stack: T.ParentNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      const child = node.childNodes[i];
      if (!defaultTreeAdapter.isElementNode(child)) continue;
      if (match(child)) return child;
      stack.push(child);
    }
  }
  return null;
}

function documentTitle(document: T.Document): string | null {
  const title = findElement(document, (el) => el.tagName === 'title' && el.namespaceURI === 'http://www.w3.org/1999/xhtml');
  const text = title ? textOf(title).replace(/\s+/g, ' ').trim() : '';
  return text || null;
}

// Elements that never show anything by themselves.
const NON_VISUAL = new Set(['script', 'style', 'template', 'noscript', 'link', 'meta', 'title']);

function isEmpty(document: T.Document): boolean {
  const body = findElement(document, (el) => el.tagName === 'body');
  if (!body) return true;
  return !body.childNodes.some(
    (child) => (defaultTreeAdapter.isTextNode(child) && child.value.trim() !== '') || (defaultTreeAdapter.isElementNode(child) && !NON_VISUAL.has(child.tagName)),
  );
}

function duplicateLabelWarnings(sections: HtmlSectionInfo[], wholePage: boolean): string[] {
  if (wholePage) return [];
  const counts = new Map<string, number>();
  for (const s of sections) counts.set(s.label, (counts.get(s.label) ?? 0) + 1);
  return [...counts]
    .filter(([, n]) => n > 1)
    .map(([label, n]) => `${n} sections share the label "${label}"; rename them if you need to tell the designs apart.`);
}
