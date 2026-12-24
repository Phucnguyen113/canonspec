// Source pieces of an ssot spec folder (design docs/design/2026-12-22-spec-rewrite-design.md §5.2): raw file
// text in, `{ pieces, unclaimed }` out. A piece is one addressable part of a file, kept verbatim with its 1-based
// lines in the original file (frontmatter included). A line no piece holds that is not blank, a heading or a table
// header / separator is returned in `unclaimed`, so no content is dropped silently. Pure; no file access.
import { findColumn, normalizeText, parseFrontmatter, parseTables, splitHeadings, stripTags } from './markdown.mjs';
import { AC_AREA, AREA_HEADING, classify, RULE_START } from './formats/ssot.mjs';

/**
 * @typedef {{ key: string, kind: string, path: string, lineStart: number, lineEnd: number, text: string }} Piece
 * @typedef {{ path: string, lines: [number, number] }} Unclaimed
 */

const ITEM_CELL = /^[A-Z]{1,3}\d+$/;
const AC_CELL = /^AC-\d+$/;
const Q_CELL = /^Q\d+$/;
const DATA_KEY = /^([A-Za-z]+\d+)/;
const SHARED_RULE = /^[-*]\s+\*\*(BR-\d+)\./;
const INDENTED = /^\s{2,}\S/;
/** The frontmatter's top-level `version:` line: its own piece, so a version bump changes nothing else. */
const VERSION_LINE = /^version\s*:/;
const isBlank = (line) => /^\s*$/.test(line);
const firstCell = (row) => stripTags(row[0] ?? '').trim();
/** Kinds of the H2s that are kept whole, with their piece key. */
const WHOLE = { related: 'related', history: 'history', source: 'crosscheck' };

/** Slug of a heading title: NFC, lowercase, leading number dropped, runs of other characters -> `-`. */
export function pieceSlug(title) {
  return String(title)
    .normalize('NFC')
    .toLowerCase()
    .replace(/^\s*\d+[.)]\s*/, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

/** Lines, headings (flat, with subtree ends) and tables of one file, all with 1-based lines of the original. */
function analyse(text) {
  const src = normalizeText(text ?? '');
  const lines = src.split('\n');
  const { body } = parseFrontmatter(src);
  const offset = lines.length - body.split('\n').length;
  const heads = [];
  const walk = (nodes, parent) => {
    for (const node of nodes) {
      const h = { level: node.level, title: node.title, line: node.line + offset, parent };
      heads.push(h);
      walk(node.children, h);
    }
  };
  walk(splitHeadings(body), null);
  heads.forEach((h, i) => {
    const next = heads.slice(i + 1).find((x) => x.level <= h.level);
    h.end = next ? next.line - 1 : lines.length;
    h.ownEnd = i + 1 < heads.length ? heads[i + 1].line - 1 : lines.length;
  });
  const tables = parseTables(body).map((t) => ({
    ...t,
    line: t.line + offset,
    rowLines: t.rowLines.map((l) => l + offset),
  }));
  const tableLine = new Set();
  const structural = new Set(heads.map((h) => h.line));
  for (const t of tables) {
    structural.add(t.line).add(t.line + 1);
    tableLine.add(t.line).add(t.line + 1);
    for (const l of t.rowLines) tableLine.add(l);
  }
  const ownerOf = (line) => heads.findLast((h) => h.line <= line) ?? null;
  return { lines, offset, heads, tables, tableLine, structural, ownerOf };
}

/** Collects pieces of one file, keeps keys unique (`-2`, `-3`) and tracks which lines are claimed. */
function collector(doc, path, pieces) {
  const claimed = new Set();
  const used = new Set(pieces.map((p) => p.key));
  const unique = (key) => {
    let k = key;
    for (let n = 2; used.has(k); n++) k = `${key}-${n}`;
    return k;
  };
  const slugs = new Map();
  const slugOf = (title) => {
    const base = pieceSlug(title) || 'section';
    const n = (slugs.get(base) ?? 0) + 1;
    slugs.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };
  /** A piece from line numbers: contiguous lines verbatim, otherwise with runs of blank lines folded to one. */
  const add = (key, kind, nums, text) => {
    const kept = nums.filter((n) => !isBlank(doc.lines[n - 1]));
    if (!kept.length) return null;
    for (const n of nums) claimed.add(n);
    let body = text;
    if (body === undefined) {
      const from = nums.indexOf(kept[0]);
      const to = nums.indexOf(kept.at(-1));
      const out = [];
      nums.slice(from, to + 1).forEach((n, i, arr) => {
        const line = doc.lines[n - 1];
        const gap = i > 0 && n !== arr[i - 1] + 1;
        if (gap && isBlank(line) && isBlank(out.at(-1) ?? 'x')) return;
        out.push(line);
      });
      body = out.join('\n');
    }
    const piece = { key: unique(key), kind, path, lineStart: kept[0], lineEnd: kept.at(-1), text: body };
    used.add(piece.key);
    pieces.push(piece);
    return piece;
  };
  const span = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
  const unclaimed = () => {
    const out = [];
    let last = null;
    doc.lines.forEach((line, i) => {
      const n = i + 1;
      if (isBlank(line)) return;
      if (claimed.has(n) || doc.structural.has(n)) {
        last = null;
        return;
      }
      if (last) last.lines[1] = n;
      else {
        last = { path, lines: [n, n] };
        out.push(last);
      }
    });
    return out;
  };
  return { add, span, slugOf, claimed, unique, unclaimed };
}

/** `<header>: <cell>` per column, cell Markdown kept. `cols` limits the columns (default: all). */
function rowText(headers, row, cols) {
  const all = Array.from({ length: Math.max(headers.length, row.length) }, (_, i) => i);
  return (cols ?? all)
    .map((i) => {
      const value = row[i] ?? '';
      return `${headers[i] ?? `column ${i + 1}`}:${value ? ` ${value}` : ''}`;
    })
    .join('\n');
}

/**
 * Lines from `from` to `to` no piece holds yet, table headers and separators left out. A table row no row piece
 * took (a struck-out `~~AC-3~~` row, a table the section does not read) is free text like any other line.
 */
function freeLines(doc, c, from, to) {
  return c.span(from, to).filter((n) => !c.claimed.has(n) && !(doc.tableLine.has(n) && doc.structural.has(n)));
}

/**
 * Rule list items whose first line matches `re` (group 1 = key) with their indented sub-lines; a blank line does
 * not end a rule when the next non-blank line is still indented (same reading as ssot.mjs `parseRules`).
 */
function addRules(doc, c, from, to, re, keyOf, kind) {
  for (let n = from; n <= to; n++) {
    if (doc.tableLine.has(n) || c.claimed.has(n)) continue;
    const m = re.exec(doc.lines[n - 1]);
    if (!m) continue;
    let last = n;
    for (;;) {
      let j = last + 1;
      while (j <= to && isBlank(doc.lines[j - 1])) j++;
      if (j > to || !INDENTED.test(doc.lines[j - 1]) || doc.structural.has(j)) break;
      last = j;
    }
    c.add(keyOf(m[1]), kind, c.span(n, last));
    n = last;
  }
}

/** Is `line` under a heading (level >= 3, inside `h2`) whose title passes `test`? */
function underHeading(doc, h2, line, test) {
  for (let h = doc.ownerOf(line); h && h !== h2; h = h.parent) if (h.level >= 3 && test(h.title)) return h;
  return null;
}

const STATE_HEADING = (title) => !AC_AREA.test(title) && /trạng thái|state/i.test(title);

/**
 * `textOf` collects, per table rule (`MESSAGES`, `STATES`), the piece holding the non-table text of the heading the rule
 * is read from (the first such heading), for a section written without a table. Returns the pass that adds the
 * `text:` pieces of the section's sub-headings, for the caller to run once every H2 has its own pieces.
 */
function classifiedSection(doc, c, h2, kind, slug, textOf) {
  const inside = (l) => l > h2.line && l <= h2.end;
  let msgRow = 0;
  let stateRow = 0;
  const msgSeen = new Set();
  for (const t of doc.tables.filter((x) => inside(x.line))) {
    t.rows.forEach((row, i) => {
      const line = t.rowLines[i];
      const cell = firstCell(row);
      const text = rowText(t.headers, row);
      const owner = doc.ownerOf(line);
      if (kind === 'items' && owner && owner.level >= 3 && ITEM_CELL.test(cell)) {
        c.add(`item:${cell}`, 'item', [line], text);
      } else if (kind === 'data' && DATA_KEY.test(cell)) {
        const display = underHeading(doc, h2, line, (title) => /hiển thị|display/i.test(title));
        const key = DATA_KEY.exec(cell)[1];
        c.add(display ? `display:${key}` : `data:${key}`, display ? 'display' : 'data', [line], text);
      } else if (kind === 'messages') {
        msgRow++;
        const key = cell && !msgSeen.has(cell) ? cell : String(msgRow);
        msgSeen.add(cell);
        c.add(`msg:${key}`, 'msg', [line], text);
      } else if (kind === 'ac' && AC_CELL.test(cell)) {
        c.add(cell, 'ac', [line], text);
      } else if (kind === 'ac' && underHeading(doc, h2, line, STATE_HEADING)) {
        stateRow++;
        c.add(`state:${stateRow}`, 'state', [line], text);
      }
    });
  }
  if (kind === 'rules' || kind === 'items') addRules(doc, c, h2.line + 1, h2.end, RULE_START, (k) => k, 'rule');
  const free = (from, to) => freeLines(doc, c, from, to);
  // `area:X` is the area heading line only: a section shows its name and nothing else, so the area's other text (a
  // note, a struck-out row) is a `text:<area heading slug>` piece from the sub-heading pass below and counts as
  // uncovered until something shows it.
  if (kind === 'items') {
    for (const area of doc.heads.filter((h) => h.level >= 3 && inside(h.line) && AREA_HEADING.test(h.title))) {
      c.add(`area:${AREA_HEADING.exec(area.title)[1]}`, 'area', [area.line]);
    }
  }
  /** A `text:` piece of `head` and the free lines up to `end`, when they hold more than blanks and headings. */
  const addText = (head, textSlug, end) => {
    const nums = free(head.line + 1, end);
    if (!nums.some((n) => !isBlank(doc.lines[n - 1]) && !doc.structural.has(n))) return null;
    return c.add(`text:${textSlug}`, 'text', [head.line, ...nums]);
  };
  // Text no row or rule holds (a legend, a note): before the first sub-heading; in the message section, anywhere,
  // because the MESSAGES rule is the whole section.
  const piece = addText(h2, slug, kind === 'messages' ? h2.end : h2.ownEnd);
  if (kind === 'messages' && piece) textOf.MESSAGES ??= [piece.key];
  // Sub-heading text pieces come after every H2's own `text:` piece (the caller runs this once all H2s are done), so
  // a sub-heading titled like a later H2 never takes that H2's key.
  return () => {
    if (kind === 'ac') {
      const states = doc.heads.filter((h) => h.level >= 3 && inside(h.line) && STATE_HEADING(h.title));
      states.forEach((h, i) => {
        const statePiece = addText(h, pieceSlug(h.title), h.end);
        if (i === 0 && statePiece) textOf.STATES ??= [statePiece.key];
      });
    }
    // Text under any other sub-heading, an area heading included (a note under `#### Ghi chú kiểm thử`, a table the
    // section does not read, a struck-out row): a `text:` piece of that heading, up to the next heading.
    for (const h of doc.heads.filter((x) => x.level >= 3 && inside(x.line))) addText(h, pieceSlug(h.title), h.ownEnd);
  };
}

function extractSpec(specText, specPath, pieces, textOf) {
  const doc = analyse(specText);
  const c = collector(doc, specPath, pieces);
  if (doc.offset > 0) {
    const frontmatter = c.span(1, doc.offset);
    const version = frontmatter.slice(1, -1).find((n) => VERSION_LINE.test(doc.lines[n - 1]));
    c.add('meta', 'meta', frontmatter.filter((n) => n !== version));
    if (version) c.add('meta:version', 'meta', [version]);
  }
  const h2s = doc.heads.filter((h) => h.level === 2);
  c.add('intro:top', 'intro', c.span(doc.offset + 1, h2s.length ? h2s[0].line - 1 : doc.lines.length));
  let seenKind = false;
  const subHeadings = [];
  for (const h2 of h2s) {
    const slug = c.slugOf(h2.title);
    const kind = classify(h2.title);
    const whole = c.span(h2.line, h2.end);
    if (!kind) c.add(seenKind ? `section:${slug}` : `intro:${slug}`, seenKind ? 'section' : 'intro', whole);
    else if (WHOLE[kind]) c.add(WHOLE[kind], WHOLE[kind], whole);
    else subHeadings.push(classifiedSection(doc, c, h2, kind, slug, textOf));
    if (kind) seenKind = true;
  }
  for (const run of subHeadings) run();
  return c.unclaimed();
}

function extractQa(qaText, qaPath, pieces) {
  const doc = analyse(qaText);
  const c = collector(doc, qaPath, pieces);
  for (const t of doc.tables) {
    const h = t.headers.map((x) => x.toLowerCase());
    if (findColumn(h, 'vấn đề', 'problem', 'question') < 0) continue;
    const hashCol = h.indexOf('#');
    const idCol = hashCol >= 0 ? hashCol : 0;
    const stateCols = [findColumn(h, 'mức', 'priority'), findColumn(h, 'trả lời', 'answer'), findColumn(h, 'status', 'trạng thái')]
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
    const width = Math.max(t.headers.length, ...t.rows.map((r) => r.length));
    const questionCols = Array.from({ length: width }, (_, i) => i).filter((i) => !stateCols.includes(i));
    t.rows.forEach((row, i) => {
      const id = stripTags(row[idCol] ?? '').trim();
      if (!Q_CELL.test(id)) return;
      const key = c.unique(id);
      const line = t.rowLines[i];
      c.add(key, 'question', [line], rowText(t.headers, row, questionCols));
      c.add(`${key}#state`, 'question-state', [line], rowText(t.headers, row, stateCols));
    });
  }
  // Text around the question rows (the intro under the title, a note of removed questions, a section of its own):
  // `qa:top` up to the first H2, `qa:<slug>` per H2.
  const h2s = doc.heads.filter((h) => h.level === 2);
  const textPiece = (key, from, to) => {
    const nums = freeLines(doc, c, from, to);
    if (nums.some((n) => !isBlank(doc.lines[n - 1]) && !doc.structural.has(n))) c.add(key, 'text', nums);
  };
  textPiece('qa:top', 1, h2s.length ? h2s[0].line - 1 : doc.lines.length);
  for (const h2 of h2s) textPiece(`qa:${c.slugOf(h2.title)}`, h2.line, h2.end);
  return c.unclaimed();
}

/**
 * Pieces of one screen: its `_SPEC.md` and, when given, its `_QA.md`. Keys are scoped to the screen (no screen
 * prefix); `path` is exactly the path given.
 * @returns {{ pieces: Piece[], unclaimed: Unclaimed[], textOf: { MESSAGES?: string[], STATES?: string[] } }}
 */
export function extractScreenPieces({ specText, specPath, qaText, qaPath }) {
  const pieces = [];
  const textOf = {};
  const unclaimed = extractSpec(specText, specPath, pieces, textOf);
  if (qaText != null) unclaimed.push(...extractQa(qaText, qaPath, pieces));
  return { pieces, unclaimed, textOf };
}

/**
 * Pieces of the shared files (`_common/<f>.md`, `docs/<f>.md`, `screen-flow.md` included): `<sharedKey>#meta`,
 * `#top`, `#<H2 slug>` (with its sub-headings), `#BR-n`, and `#role:<slug of the name>` for each roles-table row in
 * `roleRows` (the overview's, one per actor: `line` is the row's 1-based line in the file); a block piece leaves out
 * the rule lines and role rows it holds.
 * @param {{ files: { path: string, text: string, sharedKey: string, roleRows?: { line: number, name: string }[] }[] }} input
 * @returns {{ pieces: Piece[], unclaimed: Unclaimed[] }}
 */
export function extractProjectPieces({ files }) {
  const pieces = [];
  const unclaimed = [];
  for (const { path, text, sharedKey, roleRows = [] } of files) {
    const doc = analyse(text);
    const c = collector(doc, path, pieces);
    if (doc.offset > 0) c.add(`${sharedKey}#meta`, 'shared', c.span(1, doc.offset));
    for (const { line, name } of roleRows) {
      const table = doc.tables.find((t) => t.rowLines.includes(line));
      if (!table) continue;
      c.add(`${sharedKey}#role:${pieceSlug(name) || 'role'}`, 'shared', [line], rowText(table.headers, table.rows[table.rowLines.indexOf(line)]));
    }
    addRules(doc, c, doc.offset + 1, doc.lines.length, SHARED_RULE, (k) => `${sharedKey}#${k}`, 'shared');
    const rest = (from, to) => c.span(from, to).filter((n) => !c.claimed.has(n));
    const h2s = doc.heads.filter((h) => h.level === 2);
    c.add(`${sharedKey}#top`, 'shared', rest(doc.offset + 1, h2s.length ? h2s[0].line - 1 : doc.lines.length));
    for (const h2 of h2s) c.add(`${sharedKey}#${c.slugOf(h2.title)}`, 'shared', rest(h2.line, h2.end));
    unclaimed.push(...c.unclaimed());
  }
  return { pieces, unclaimed };
}
