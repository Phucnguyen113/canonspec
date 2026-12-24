// Zero-dependency Markdown helpers for `canonspec import`. Every function is pure: text in, data out.
// All of them accept raw file text (BOM, CRLF) and normalise it first, so callers never have to.

/** Strip a UTF-8 BOM and turn CRLF / lone CR into LF. */
export function normalizeText(text) {
  return String(text).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

function unquote(value) {
  const v = value.trim();
  if (v.length >= 2 && ((v[0] === '"' && v.at(-1) === '"') || (v[0] === "'" && v.at(-1) === "'"))) {
    return v.slice(1, -1);
  }
  return v;
}

function parseScalarOrList(raw) {
  const v = raw.trim();
  if (v === '') return null;
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim();
    return inner === '' ? [] : inner.split(',').map((s) => unquote(s));
  }
  return unquote(v);
}

/**
 * Flat YAML frontmatter: `key: scalar`, `key: [a, b]`, `key:` followed by `- item` lines, empty -> null.
 * Returns the remaining body (without the frontmatter block). No block -> `{ data: {}, body: text }`.
 */
export function parseFrontmatter(text) {
  const src = normalizeText(text);
  const lines = src.split('\n');
  if (lines[0].trim() !== '---') return { data: {}, body: src };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end === -1) return { data: {}, body: src };
  const data = {};
  let currentKey = null;
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      data[currentKey].push(unquote(item[1]));
      continue;
    }
    const kv = /^([A-Za-z0-9_.-]+):(.*)$/.exec(line);
    if (!kv) continue;
    currentKey = kv[1];
    data[currentKey] = parseScalarOrList(kv[2]);
  }
  return { data, body: lines.slice(end + 1).join('\n') };
}

const HEADING_RE = /^(#{1,6})[ \t　]+(.*?)[ \t　#]*$/;

/**
 * Headings as a tree. `content` is the heading's own text up to the next heading of any level
 * (children hold the rest). `line` is 1-based within the given text. Fenced code is skipped.
 */
export function splitHeadings(body) {
  const lines = normalizeText(body).split('\n');
  const roots = [];
  const stack = [];
  let fence = null;
  let current = null;
  let buf = [];
  const flush = () => {
    if (current) current.content = buf.join('\n');
    buf = [];
  };
  lines.forEach((line, idx) => {
    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
    }
    const m = fence === null && !fenceMatch ? HEADING_RE.exec(line) : null;
    if (!m) {
      buf.push(line);
      return;
    }
    flush();
    const node = { level: m[1].length, title: m[2], line: idx + 1, content: '', children: [] };
    while (stack.length && stack.at(-1).level >= node.level) stack.pop();
    if (stack.length) stack.at(-1).children.push(node);
    else roots.push(node);
    stack.push(node);
    current = node;
  });
  flush();
  return roots;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cell = '';
  let inCode = false;
  // An odd number of backticks means one is a stray character, not a code span: do not let it
  // swallow the remaining pipes.
  const codeAware = (s.match(/`/g) || []).length % 2 === 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (ch === '`' && codeAware) {
      inCode = !inCode;
      cell += ch;
    } else if (ch === '`') {
      cell += ch;
    } else if (ch === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += ch;
    }
  }
  cells.push(cell.trim());
  return cells;
}

const SEPARATOR_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const isPipeLine = (line) => line.trimStart().startsWith('|');
const FENCE_RE = /^\s*(```|~~~)/;

/**
 * All pipe tables in the text. `line` is the 1-based line of the header row, `rowLines[i]` the line of `rows[i]`.
 * A table goes on past blank lines and prose (a note under its rows) when the next pipe line is a row with the
 * header's number of cells: not the header of a new table, not a separator. The prose stays text. A heading or a code
 * fence in between ends the table, and so does a row with another number of cells.
 * A fence after a table ends it on purpose (code is no place for rows); the counter still counts rows after it.
 */
export function parseTables(text) {
  const lines = normalizeText(text).split('\n');
  const tables = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const fenceMatch = FENCE_RE.exec(lines[i]);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1];
      else if (fence === fenceMatch[1]) fence = null;
      continue;
    }
    if (fence !== null) continue;
    if (!lines[i].trimStart().startsWith('|') || i + 1 >= lines.length || !SEPARATOR_RE.test(lines[i + 1])) continue;
    const headers = splitRow(lines[i]);
    const rows = [];
    const rowLines = [];
    let j = i + 2;
    for (;;) {
      while (j < lines.length && isPipeLine(lines[j])) {
        rows.push(splitRow(lines[j]));
        rowLines.push(j + 1);
        j++;
      }
      let k = j;
      while (k < lines.length && !isPipeLine(lines[k]) && !HEADING_RE.test(lines[k]) && !FENCE_RE.test(lines[k])) k++;
      const continues =
        k < lines.length &&
        isPipeLine(lines[k]) &&
        !SEPARATOR_RE.test(lines[k]) &&
        !(k + 1 < lines.length && SEPARATOR_RE.test(lines[k + 1])) &&
        splitRow(lines[k]).length === headers.length;
      if (!continues) break;
      j = k;
    }
    tables.push({ headers, rows, line: i + 1, rowLines });
    i = j - 1;
  }
  return tables;
}

/** Index of the first header containing any keyword (case-insensitive); -1 when none does. */
export function findColumn(headers, ...keywords) {
  const lowered = keywords.map((k) => k.toLowerCase());
  return headers.findIndex((h) => {
    const hl = h.toLowerCase();
    return lowered.some((k) => hl.includes(k));
  });
}

/** Remove `<a id="…"></a>` / `<a name="…"></a>` anchors. */
export function stripTags(text) {
  return text.replace(/<a\s+(?:id|name)="[^"]*"\s*>\s*<\/a>/gi, '');
}

/**
 * References inside text:
 *  - `[label](#br-3)`                 -> { kind: 'anchor', target: 'br-3', label }
 *  - `*(_common/x.md BR-1)*`          -> { kind: 'common', target: '_common/x', label: 'BR-1' }
 *  - `*(Q12)*`, `*(B1, Q12, Q13)*`    -> one { kind: 'question', target: 'Q12' } per Q token
 * `raw` is the matched text (for a `*( … )*` group, the whole group).
 */
export function extractRefs(text) {
  const found = [];
  const src = normalizeText(text);
  for (const m of src.matchAll(/\[([^\]]*)\]\(#([^)\s]+)\)/g)) {
    found.push({ index: m.index, ref: { kind: 'anchor', target: m[2], label: m[1], raw: m[0] } });
  }
  for (const m of src.matchAll(/\*\(([^)]*)\)\*/g)) {
    for (const part of m[1].split(',').map((s) => s.trim())) {
      const common = /^(_common\/[^\s/]+?)\.md(?:\s+(.+))?$/.exec(part);
      if (common) {
        const ref = { kind: 'common', target: common[1], raw: m[0] };
        if (common[2]) ref.label = common[2];
        found.push({ index: m.index, ref });
      } else if (/^Q\d+$/.test(part)) {
        found.push({ index: m.index, ref: { kind: 'question', target: part, raw: m[0] } });
      }
    }
  }
  return found.sort((a, b) => a.index - b.index).map((f) => f.ref);
}
