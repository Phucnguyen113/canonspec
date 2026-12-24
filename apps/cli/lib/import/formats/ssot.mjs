// Parser for the `spec_format: ssot` folder format (see docs/design/2026-12-14-spec-folder-import-design.md
// sections 4, 5 and 7). Pure: all file access goes through the `read` callback; no LLM, no network.
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { attachProjectPieces, attachScreenPieces } from '../attach-pieces.mjs';
import { findColumn, normalizeText, parseFrontmatter, parseTables, splitHeadings, stripTags } from '../markdown.mjs';
import { extractProjectPieces, extractScreenPieces } from '../pieces.mjs';

export class SsotFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SsotFormatError';
  }
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const toText = (data) => normalizeText(Buffer.isBuffer(data) ? data.toString('utf8') : String(data));
const cell = (row, i) => (i >= 0 && i < row.length ? stripTags(row[i]).trim() : '');
const isDash = (v) => /^[—–-]*$/.test(v.trim());
const ITEM_ID = /\b[A-Z]{1,3}\d+\b/g;
export const AC_AREA = /^(?:Khu|Area|Vùng)\s+[A-Za-z0-9]+/i;
const PROTECTED = /\[[^\]]*\]\([^)]*\)|`[^`]*`/;

function checkFormat(fm, path) {
  if (fm.spec_format !== 'ssot') {
    const shown = fm.spec_format == null ? '(none)' : String(fm.spec_format);
    throw new SsotFormatError(`${basename(path)}: spec_format is ${shown}, only "ssot" is supported`);
  }
}

// ---------------------------------------------------------------------------------------------
// Heading classification

export const H2_KINDS = [
  ['related', /liên quan|related/i],
  ['history', /lịch sử|history|change ?log/i],
  ['source', /đối chiếu|cross-?check/i],
  ['rules', /quy tắc|nghiệp vụ|business rule/i],
  ['data', /dữ liệu|data spec/i],
  ['items', /item|hành vi|behaviou?r/i],
  ['messages', /message|thông báo/i],
  ['ac', /nghiệm thu|acceptance/i],
];
const SKIPPED_KINDS = new Set(['related', 'history', 'source', 'unknown']);
const stripNumber = (title) => title.replace(/^\d+[.)]\s*/, '').trim();

export function classify(title) {
  for (const [kind, re] of H2_KINDS) if (re.test(title)) return kind;
  return null;
}

/** Flat list of every heading with the kind of the H2 it sits under, in document order. */
function flatten(roots) {
  const entries = [];
  let seenKind = false;
  const walk = (nodes, kind) => {
    for (const node of nodes) {
      let k = kind;
      if (node.level === 1) k = 'intro';
      else if (node.level === 2) {
        const c = classify(node.title);
        if (c) {
          k = c;
          seenKind = true;
        } else k = seenKind ? 'unknown' : 'description';
      }
      entries.push({ node, kind: k });
      walk(node.children, k);
    }
  };
  walk(roots, 'intro');
  return entries;
}

function render(node) {
  const own = `${'#'.repeat(node.level)} ${stripNumber(node.title)}\n${node.content}`;
  return [own, ...node.children.map(render)].join('\n');
}

// ---------------------------------------------------------------------------------------------
// References

/** Same rule as the server's sanitizeRefLabel: a `[`/`]` in a name would end the link label early (the server then
 * cannot read the link), so brackets become parentheses and a line break a space. */
const linkLabel = (text) => String(text).replace(/\[/g, '(').replace(/\]/g, ')').replace(/\s+/g, ' ').trim();

function itemLink(key, name) {
  return `[@${linkLabel(`${key} ${name}`)}](key:${key})`;
}

/**
 * Anchors `[Name · BR-3](#br-3)` -> `[@BR-3 Name](key:BR-3)`; `*(_common/x.md BR-1)*` -> link to the
 * shared spec. An anchor that matches nothing becomes plain label text and is listed.
 */
function convertRefs(text, ctx, where) {
  let out = text.replace(/\[([^\]]*)\]\(#([^)\s]+)\)/g, (_m, label, target) => {
    const key = target.toUpperCase();
    if (ctx.ruleKeys.has(key) || ctx.itemKeys.has(key)) {
      const i = label.lastIndexOf(' · ');
      const name = i >= 0 ? label.slice(0, i).trim() : label.trim();
      return itemLink(key, name || key);
    }
    ctx.notes.push({ kind: 'unresolved-ref', detail: `${where}: #${target}` });
    return label;
  });
  out = out.replace(/\*\(([^)]*)\)\*/g, (m, inner) => {
    let changed = false;
    const parts = inner.split(',').map((raw) => {
      const part = raw.trim();
      const c = /^(_common\/[^\s/]+?)\.md(?:\s+(.+))?$/.exec(part);
      if (!c) return part;
      changed = true;
      const name = c[1].split('/')[1];
      return `[@${c[2] ? `${c[2]} ` : ''}${name}](key:shared/${c[1]})`;
    });
    return changed ? `*(${parts.join(', ')})*` : m;
  });
  return out;
}

/** Link the item IDs written in a behaviour cell, outside existing links and code. */
function linkItemIds(text, ctx, selfKey) {
  return text
    .split(new RegExp(`(${PROTECTED.source})`))
    .map((seg, i) => {
      if (i % 2 === 1) return seg;
      return seg.replace(ITEM_ID, (id) => (id !== selfKey && ctx.itemKeys.has(id) ? itemLink(id, ctx.itemNames.get(id)) : id));
    })
    .join('');
}

// ---------------------------------------------------------------------------------------------
// Item types

const TYPE_MAP = [
  [/^(ô chọn ngày|ô ngày|date|lịch)/, 'Datepicker'],
  [/^(ô chọn|select|dropdown|combo)/, 'Dropdown'],
  [/^(ô nhập|ô chữ|text ?input|textbox|text ?area|input)/, 'Textbox'],
  [/^(ô tích|checkbox|check box)/, 'Checkbox'],
  [/^(radio|nút chọn)/, 'Radio'],
  [/^(nút|button)/, 'Button'],
  [/^(link|liên kết)/, 'Link'],
  [/^(tiêu đề|title|nhãn|label|chữ|text|cột|column|dòng|row|tooltip)/, 'Text'],
  [/^(icon|biểu tượng)/, 'Icon'],
  [/^(ảnh|hình|image)/, 'Image'],
  [/^tab/, 'Tab'],
  [/^(tag|badge|nhãn trạng thái)/, 'Tag'],
  [/^(switch|công tắc)/, 'Switch'],
];

function mapType(raw) {
  const t = raw.normalize('NFC').toLowerCase().trim();
  for (const [re, type] of TYPE_MAP) if (re.test(t)) return { type, known: true };
  return { type: 'Text', known: false };
}

// ---------------------------------------------------------------------------------------------
// Section parsers

const INDENTED = /^\s{2,}\S/;
const BLANK = /^\s*$/;
/** First line of a `- **BR-n. Name.** text` / `- **UI-n. …**` rule; group 1 is the key. */
export const RULE_START = /^[-*]\s+\*\*((?:BR|UI)-\d+)\.\s*(.*?)\*\*(.*)$/;
/** Screen area heading in the items section: `A. Title`, `A) Title`, `Khu A: Title`; group 1 is the code. */
export const AREA_HEADING = /^(?:(?:Khu|Area|Vùng)\s+)?([A-Za-z0-9]+)\s*[.):：]\s+(.+)$/i;

/**
 * A rule struck out by the BrSE (removed, kept for history): `- ~~**UI-4. Name.**~~ …`, also `- **~~BR-2. …~~**`.
 * Matched on the line without its `<a id>` tags; group 1 is the key.
 */
const STRUCK_RULE = /^[-*]\s+[*~\s]*~~[*~\s]*((?:BR|UI)-\d+)\b/;
/**
 * A key cell wholly struck out (`~~B5~~`, `~~ AC-12 ~~`): the row was removed by the BrSE and is no element. A cell
 * struck only in part (`A5 ~~A1~~`) is not: it stays a key, and the counter's mismatch flags it.
 */
const STRUCK_CELL = /^\s*~~\s*([^~]+?)\s*~~\s*$/;
const isStruck = (key) => STRUCK_CELL.test(key);
const unstruck = (key) => STRUCK_CELL.exec(key)?.[1] ?? key;

/**
 * Rules `- **BR-n. Name.** text` and the indented lines under them. A blank line does not end a rule when the next
 * non-blank line is still indented (a loose list). `leftover` gets the lines no rule took, for the report; `struck`
 * the keys of struck-out rules, which are skipped with their indented lines.
 */
function parseRules(content, leftover = null, struck = []) {
  const lines = content.split('\n');
  const rules = [];
  /** Index of the last indented line of the list item starting at `i`. */
  const itemEnd = (i, body) => {
    for (;;) {
      let j = i + 1;
      while (j < lines.length && BLANK.test(lines[j])) j++;
      if (j >= lines.length || !INDENTED.test(lines[j])) return i;
      for (let k = i + 1; k < j; k++) body?.push('');
      body?.push(stripTags(lines[j]).replace(/\s+$/, ''));
      i = j;
    }
  };
  for (let i = 0; i < lines.length; i++) {
    const m = RULE_START.exec(lines[i]);
    if (!m) {
      const gone = STRUCK_RULE.exec(stripTags(lines[i]));
      if (gone) {
        struck.push(gone[1]);
        i = itemEnd(i, null);
      } else if (leftover && stripTags(lines[i]).trim()) leftover.push(stripTags(lines[i]).trim());
      continue;
    }
    const body = [stripTags(m[3]).trim()];
    i = itemEnd(i, body);
    rules.push({ key: m[1], name: m[2].replace(/\.\s*$/, '').trim(), logic: body.join('\n').trim() });
  }
  return rules;
}

/** Report line for a struck-out key: it is left out on purpose, not lost. */
const struckNote = (key) => ({ kind: 'struck-out', detail: unstruck(key) });

function parseItemTables(entries, notes) {
  const sections = [];
  const items = [];
  for (const { node, kind } of entries) {
    if (kind !== 'items' || node.level < 3) continue;
    // `A. Title`, `A) Title`, `Khu A: Title`; a heading without a code gives items without a section (noted).
    const head = AREA_HEADING.exec(node.title);
    for (const table of parseTables(node.content)) {
      const h = table.headers.map((x) => x.toLowerCase());
      const idCol = h.findIndex((x) => x === 'id');
      const typeCol = findColumn(h, 'loại', 'type');
      if (idCol < 0 || typeCol < 0) continue;
      const viCol = findColumn(h, 'việt', 'vietnam');
      const jaCol = findColumn(h, 'nhật', 'japan', 'label');
      const behCol = findColumn(h, 'hành vi', 'behav');
      if (head && !sections.some((s) => s.code === head[1])) sections.push({ code: head[1], name: head[2].trim() });
      for (const row of table.rows) {
        const key = cell(row, idCol);
        if (!key || isDash(key)) continue;
        if (isStruck(key)) {
          notes.push(struckNote(key));
          continue;
        }
        if (items.some((it) => it.key === key)) {
          notes.push({ kind: 'duplicate-key', detail: `item ${key} appears more than once (first kept)` });
          continue;
        }
        const ja = cell(row, jaCol);
        const vi = cell(row, viCol);
        const name = { vi: vi && !isDash(vi) ? vi : ja };
        if (ja && !isDash(ja) && ja !== name.vi) name.ja = ja;
        const rawType = cell(row, typeCol);
        const { type, known } = mapType(rawType);
        if (!known) notes.push({ kind: 'unknown-type', detail: `${key}: ${rawType || '(empty)'}` });
        if (!head) notes.push({ kind: 'item-without-section', detail: `${key}: heading "${node.title}" has no area code` });
        const item = { key, name, type, behaviour: isDash(cell(row, behCol)) ? '' : cell(row, behCol) };
        if (head) item.section = head[1];
        items.push(item);
      }
    }
  }
  return { sections, items };
}

const NONE_WORDS = /^(trống|chưa chọn|không có|empty|none|—|–|-)$/i;

function parseDefault(raw) {
  const out = {};
  for (const part of raw.split(' · ').map((s) => s.trim())) {
    if (!part) continue;
    if (/placeholder/i.test(part)) {
      const code = /`([^`]*)`/.exec(part);
      const text = code ? code[1] : part.replace(/^.*?placeholder\s*/i, '').trim();
      if (text) out.formatPlaceholder = text;
    } else if (!NONE_WORDS.test(part)) {
      out.default = part.replace(/^`([^`]*)`$/, '$1');
    }
  }
  return out;
}

/** key -> { fields: {required, default, formatPlaceholder, max}, lines: ['- **Header**: value'] } */
function parseDataRows(entries) {
  const byKey = new Map();
  const slot = (key) => {
    if (!byKey.has(key)) byKey.set(key, { fields: {}, lines: [] });
    return byKey.get(key);
  };
  for (const { node, kind } of entries) {
    if (kind !== 'data') continue;
    for (const table of parseTables(node.content)) {
      const h = table.headers.map((x) => x.toLowerCase());
      const reqCol = findColumn(h, 'bắt buộc', 'required');
      const defCol = findColumn(h, 'mặc định', 'default', 'placeholder');
      const limCol = findColumn(h, 'giới hạn', 'limit', 'max');
      const srcCol = findColumn(h, 'nguồn', 'source');
      for (const row of table.rows) {
        const key = (/^([A-Za-z]+\d+)/.exec(cell(row, 0)) || [])[1];
        if (!key) continue;
        const s = slot(key);
        for (let c = 1; c < table.headers.length; c++) {
          const value = cell(row, c);
          if (c === srcCol || !value || isDash(value)) continue;
          if (c === reqCol) {
            if (/^(có|yes|true|○|〇)$/i.test(value)) {
              s.fields.required = true;
              continue;
            }
            if (/^(không|no|false|×)$/i.test(value)) {
              s.fields.required = false;
              continue;
            }
          }
          if (c === defCol) {
            const d = parseDefault(value);
            Object.assign(s.fields, d);
            if (d.default !== undefined || d.formatPlaceholder !== undefined) continue;
            if (NONE_WORDS.test(value)) continue;
          }
          if (c === limCol) {
            const m = /(?:tối đa|max(?:imum)?|up to)\s*(\d+)/i.exec(value);
            if (m) s.fields.max = Number(m[1]);
          }
          s.lines.push(`- **${table.headers[c]}**: ${value}`);
        }
      }
    }
  }
  return byKey;
}

const PRIORITY = new Map([
  ['cao', 'high'],
  ['high', 'high'],
  ['trung', 'normal'],
  ['trung bình', 'normal'],
  ['medium', 'normal'],
  ['thấp', 'low'],
  ['low', 'low'],
]);
const STATUS = new Map([
  ['reflected', 'closed'],
  ['partial', 'answered'],
  ['waiting', 'open'],
  ['open', 'open'],
]);

function parseQuestions(text, screenId, ctx, notes) {
  const questions = [];
  for (const table of parseTables(text)) {
    const h = table.headers.map((x) => x.toLowerCase());
    const idCol = h.findIndex((x) => x === '#') >= 0 ? h.findIndex((x) => x === '#') : 0;
    const prioCol = findColumn(h, 'mức', 'priority');
    const probCol = findColumn(h, 'vấn đề', 'problem', 'question');
    const srcCol = findColumn(h, 'nguồn', 'source');
    const optCol = findColumn(h, 'phương án', 'option');
    const ansCol = findColumn(h, 'trả lời', 'answer');
    const statusCol = findColumn(h, 'status', 'trạng thái');
    if (probCol < 0) continue;
    for (const row of table.rows) {
      const id = cell(row, idCol);
      if (isStruck(id)) {
        notes.push(struckNote(id));
        continue;
      }
      if (!/^Q\d+$/.test(id)) continue;
      const where = `${screenId}/${id}`;
      if (questions.some((x) => x.key === where)) {
        notes.push({ kind: 'duplicate-key', detail: `question ${where} appears more than once (first kept)` });
        continue;
      }
      const prioRaw = cell(row, prioCol);
      let priority = PRIORITY.get(prioRaw.toLowerCase());
      if (!priority) {
        priority = 'normal';
        notes.push({ kind: 'unknown-priority', detail: `${where}: ${prioRaw || '(empty)'}` });
      }
      const statusRaw = cell(row, statusCol);
      let status = STATUS.get(statusRaw.toLowerCase());
      if (!status) {
        status = 'open';
        notes.push({ kind: 'unknown-status', detail: `${where}: ${statusRaw || '(empty)'}` });
      }
      const options = cell(row, optCol);
      let body = cell(row, probCol);
      if (options && !isDash(options)) body += `\n\nPhương án: ${options}`;
      const q = { key: where, body: convertRefs(body, ctx, where), priority, status };
      const answer = cell(row, ansCol);
      if (answer && !isDash(answer)) q.answer = convertRefs(answer, ctx, where);
      const itemKey = (cell(row, srcCol).match(ITEM_ID) || []).find((t) => ctx.itemKeys.has(t));
      if (itemKey) q.itemKey = itemKey;
      questions.push(q);
    }
  }
  return questions;
}

function parseAcs(entries, ctx, itemSection, notes, stats) {
  const acs = [];
  for (const { node, kind } of entries) {
    if (kind !== 'ac') continue;
    const area = (/^(?:Khu|Area|Vùng)\s+([A-Za-z0-9]+)/i.exec(node.title) || [])[1] ?? null;
    for (const table of parseTables(node.content)) {
      const h = table.headers.map((x) => x.toLowerCase());
      const acCol = h.findIndex((x) => x === 'ac') >= 0 ? h.findIndex((x) => x === 'ac') : 0;
      const ruleCol = findColumn(h, 'quy tắc', 'rule');
      const givenCol = findColumn(h, 'given');
      const whenCol = findColumn(h, 'when');
      const thenCol = findColumn(h, 'then');
      if (givenCol < 0 || whenCol < 0 || thenCol < 0) continue;
      for (const row of table.rows) {
        const key = cell(row, acCol);
        if (!key || isDash(key)) continue;
        if (isStruck(key)) {
          notes.push(struckNote(key));
          continue;
        }
        if (acs.some((x) => x.key === key)) {
          notes.push({ kind: 'duplicate-key', detail: `AC ${key} appears more than once (first kept)` });
          continue;
        }
        const rule = cell(row, ruleCol);
        const prefix = [];
        const targets = [];
        const seenRule = new Set();
        const useRule = (id, label) => {
          if (seenRule.has(id)) return;
          seenRule.add(id);
          if (ctx.ruleKeys.has(id)) prefix.push(itemLink(id, ctx.ruleNames.get(id)));
          else {
            notes.push({ kind: 'unresolved-ref', detail: `${key}: ${label}` });
            prefix.push(label);
          }
        };
        const ruleNoLinks = rule.replace(/\[([^\]]*)\]\(#([^)\s]+)\)/g, (_m, label, target) => {
          const id = target.toUpperCase();
          if (/^(BR|UI)-\d+$/.test(id) || ctx.ruleKeys.has(id)) useRule(id, `#${target}`);
          else if (ctx.itemKeys.has(id)) targets.push(id);
          else {
            notes.push({ kind: 'unresolved-ref', detail: `${key}: #${target}` });
            prefix.push(label);
          }
          return ' ';
        });
        for (const m of ruleNoLinks.matchAll(/\b(?:BR|UI)-\d+\b/g)) useRule(m[0], m[0]);
        for (const id of ruleNoLinks.match(ITEM_ID) || []) {
          if (ctx.itemKeys.has(id)) {
            if (!targets.includes(id)) targets.push(id);
          } else if (!prefix.includes(id)) {
            notes.push({ kind: 'unresolved-ref', detail: `${key}: ${id}` });
            prefix.push(id);
          }
        }
        const sections = new Set(targets.map((t) => itemSection.get(t)));
        let section = area;
        if (sections.size === 1) {
          section = [...sections][0] ?? area;
          if (area && section !== area) stats.acHeadingMismatch++;
        }
        const given = convertRefs(cell(row, givenCol), ctx, key);
        const ac = {
          key,
          given: prefix.length ? `${prefix.join(', ')} — ${given}` : given,
          when: convertRefs(cell(row, whenCol), ctx, key),
          then: convertRefs(cell(row, thenCol), ctx, key),
          targets,
        };
        if (section) ac.section = section;
        acs.push(ac);
      }
    }
  }
  return acs;
}

function loadBoxes(files, read, notes) {
  const designs = [];
  const boxesByItem = new Map();
  if (!files.boxes) {
    notes.push({ kind: 'missing-file', detail: `${files.screenId}: annotation boxes file (items are imported without boxes)` });
    return { designs, boxesByItem };
  }
  let json;
  try {
    json = JSON.parse(toText(read(files.boxes)));
  } catch (e) {
    notes.push({ kind: 'missing-file', detail: `${files.boxes}: unreadable (${e.message})` });
    return { designs, boxesByItem };
  }
  for (const [designKey, entry] of Object.entries(json)) {
    if (!entry || typeof entry !== 'object') continue;
    const screenDir = dirname(files.spec);
    const imagePath = join(screenDir, String(entry.image ?? ''));
    const rel = relative(screenDir, imagePath);
    let data = null;
    if (!entry.image || rel.startsWith('..') || isAbsolute(rel)) {
      notes.push({ kind: 'missing-file', detail: `${designKey}: screenshot path ${entry.image ?? '(none)'} is not inside the screen folder (its items are imported without boxes)` });
      continue;
    }
    try {
      data = Buffer.from(read(imagePath));
    } catch {
      notes.push({ kind: 'missing-file', detail: `${designKey}: screenshot ${entry.image ?? '(none)'} (its items are imported without boxes)` });
      continue;
    }
    designs.push({ key: designKey, label: designKey, imageBase64: data.toString('base64'), sha256: sha256(data) });
    for (const [itemKey, box] of Object.entries(entry.boxes ?? {})) {
      if (!Array.isArray(box) || box.length < 4) continue;
      if (boxesByItem.has(itemKey)) {
        notes.push({ kind: 'duplicate-key', detail: `${itemKey} is boxed in designs ${boxesByItem.get(itemKey).designKey} and ${designKey} (first kept)` });
        continue;
      }
      boxesByItem.set(itemKey, { designKey, bbox: { x: box[0], y: box[1], w: box[2], h: box[3] } });
    }
  }
  return { designs, boxesByItem };
}

// ---------------------------------------------------------------------------------------------
// Public API

const slashPath = (p) => p.split('\\').join('/');
/** Path as it goes into a bundle: relative to the import root when there is one. */
const bundlePath = (root, path) => (root ? slashPath(relative(root, path)) : path);

/**
 * Parse one screen into a bundle (design 7.2). `read(path)` returns file contents (string or Buffer).
 * Also returns `unclaimed` (lines no source piece holds) and `stats.acHeadingMismatch`: ACs whose targets' area differs
 * from their `Khu X` heading.
 */
export function parseScreen(files, read) {
  const notes = [];
  const specText = Buffer.from(read(files.spec));
  const { data: fm, body } = parseFrontmatter(specText.toString('utf8'));
  checkFormat(fm, files.spec);
  const entries = flatten(splitHeadings(body));

  for (const { node, kind } of entries) {
    if (node.level === 2 && SKIPPED_KINDS.has(kind)) {
      notes.push({ kind: 'skipped-heading', detail: stripNumber(node.title) });
    }
  }

  const rules = [];
  const addRule = (r) => {
    if (rules.some((x) => x.key === r.key)) notes.push({ kind: 'duplicate-key', detail: `rule ${r.key} appears more than once (first kept)` });
    else rules.push(r);
  };
  for (const { node, kind } of entries) {
    if (kind !== 'rules' && kind !== 'items') continue;
    // Only the rules section is plain rule text; the items section also holds tables and other prose.
    const leftover = kind === 'rules' ? [] : null;
    const struck = [];
    parseRules(node.content, leftover, struck).forEach(addRule);
    for (const key of struck) notes.push(struckNote(key));
    for (const text of leftover ?? []) notes.push({ kind: 'rules-text-not-read', detail: `${stripNumber(node.title)}: ${text.length > 120 ? `${text.slice(0, 117)}...` : text}` });
  }
  for (const { node, kind } of entries) {
    if (kind === 'messages' && node.level === 2) {
      addRule({ key: 'MESSAGES', name: stripNumber(node.title), logic: stripTags(node.content).trim() });
    }
    if (kind === 'ac' && node.level >= 3 && !AC_AREA.test(node.title) && /trạng thái|state/i.test(node.title)) {
      addRule({ key: 'STATES', name: stripNumber(node.title), logic: stripTags(node.content).trim() });
    }
  }

  const { sections, items } = parseItemTables(entries, notes);
  const ctx = {
    notes,
    ruleKeys: new Set(rules.map((r) => r.key)),
    ruleNames: new Map(rules.map((r) => [r.key, r.name])),
    itemKeys: new Set(items.map((i) => i.key)),
    itemNames: new Map(items.map((i) => [i.key, i.name.vi])),
  };
  const itemSection = new Map(items.map((i) => [i.key, i.section]));

  const { designs, boxesByItem } = loadBoxes(files, read, notes);
  const dataRows = parseDataRows(entries);

  const outItems = items.map((it) => {
    const data = dataRows.get(it.key);
    const logicParts = [];
    const beh = it.behaviour ? linkItemIds(convertRefs(it.behaviour, ctx, it.key), ctx, it.key) : '';
    if (beh) logicParts.push(beh);
    if (data?.lines.length) logicParts.push(data.lines.map((l) => convertRefs(l, ctx, it.key)).join('\n'));
    const out = { key: it.key, ...(it.section ? { section: it.section } : {}), name: it.name, type: it.type };
    const box = boxesByItem.get(it.key);
    if (box) {
      out.designKey = box.designKey;
      out.bbox = box.bbox;
    } else if (designs.length) {
      notes.push({ kind: 'item-without-box', detail: it.key });
    }
    out.spec = { ...(data?.fields ?? {}), logic: logicParts.join('\n\n') };
    return out;
  });
  for (const key of boxesByItem.keys()) {
    if (!ctx.itemKeys.has(key)) notes.push({ kind: 'box-without-item', detail: `${boxesByItem.get(key).designKey}/${key}` });
  }

  const outRules = rules.map((r) => ({ ...r, logic: convertRefs(r.logic, ctx, r.key) }));

  const stats = { acHeadingMismatch: 0 };
  const acs = parseAcs(entries, ctx, itemSection, notes, stats);

  let questions = [];
  let qaText;
  if (files.qa) {
    try {
      qaText = toText(read(files.qa));
      questions = parseQuestions(qaText, fm.screen_id ?? files.screenId, ctx, notes);
    } catch (e) {
      // Importing without its questions would look like they were all removed from the file.
      throw new SsotFormatError(`${basename(files.qa)}: unreadable (${e.message})`);
    }
  } else {
    notes.push({ kind: 'missing-file', detail: `${files.screenId}: QA file` });
  }

  const intro = entries.find((e) => e.kind === 'intro')?.node.content ?? '';
  const descParts = [
    intro
      .split('\n')
      .filter((l) => !/^\s*!\[[^\]]*\]\([^)]*\)\s*$/.test(l))
      .join('\n')
      .trim(),
    ...entries.filter((e) => e.node.level === 2 && e.kind === 'description').map((e) => render(e.node).trim()),
  ].filter(Boolean);
  const description = convertRefs(
    stripTags(descParts.join('\n\n')).replace(/^\s*!\[[^\]]*\]\([^)]*\)\s*$/gm, ''),
    ctx,
    'description',
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const screen = { screenId: String(fm.screen_id ?? files.screenId), name: String(fm.title ?? files.screenId) };
  if (fm.version != null) screen.version = String(fm.version);
  if (fm.figma) screen.designUrl = String(fm.figma);
  screen.description = description;

  const sourcePath = bundlePath(files.root, files.spec);
  const { pieces, unclaimed, textOf } = extractScreenPieces({
    specText: specText.toString('utf8'),
    specPath: sourcePath,
    qaText,
    qaPath: files.qa ? bundlePath(files.root, files.qa) : undefined,
    screenId: screen.screenId,
  });
  const bundle = {
    format: 'ssot',
    formatVersion: 2,
    source: { path: sourcePath, sha256: sha256(specText) },
    screen,
    designs,
    sections,
    items: outItems,
    rules: outRules,
    acs,
    questions,
  };
  return { bundle: attachScreenPieces(bundle, pieces, textOf), notes, stats, unclaimed };
}

export function sharedKey(root, path) {
  const rel = relative(root, path).split('\\').join('/').replace(/\.md$/i, '');
  return rel.replace(/^specs\//, '');
}

function firstH1(body) {
  const m = /^#[ \t　]+(.+?)[ \t　]*$/m.exec(body);
  return m ? { title: m[1], rest: body.replace(m[0], '').replace(/^\n+/, '') } : null;
}

/**
 * Shared specs (`_common`, `docs`), the overview and its actors, with the source pieces of every file read
 * (`screen-flow.md` too, although flows are not imported). `complete` is false here: only the caller knows whether
 * `common` and `docs` are the whole folder. `unreadable` lists the files that could not be read: with any, the bundle
 * is not complete.
 */
export function parseProject(root, common, docs, read) {
  const notes = [];
  const sharedSpecs = [];
  let overview;
  let overviewKey;
  /** The line, in the overview file, of the roles-table row each actor was read from (same order as the actors). */
  const roleLines = [];
  const sources = [];
  const unreadable = [];
  const load = (path) => {
    try {
      const text = toText(read(path));
      const parsed = parseFrontmatter(text);
      const source = { path: slashPath(relative(root, path)), text, sharedKey: sharedKey(root, path) };
      sources.push(source);
      return { ...parsed, source, offset: text.split('\n').length - parsed.body.split('\n').length };
    } catch (e) {
      notes.push({ kind: 'missing-file', detail: `${path}: unreadable (${e.message})` });
      unreadable.push(slashPath(relative(root, path)));
      return null;
    }
  };
  for (const path of [...common, ...docs]) {
    const name = basename(path);
    if (!/\.md$/i.test(name)) {
      notes.push({ kind: 'skipped-file', detail: relative(root, path) });
      continue;
    }
    if (name === 'screen-flow.md') {
      load(path);
      notes.push({ kind: 'skipped-file', detail: `${relative(root, path)} (flows are not imported)` });
      continue;
    }
    const parsed = load(path);
    if (!parsed) continue;
    const { data, body, offset, source } = parsed;
    if (data.spec_format != null && data.spec_format !== 'ssot') checkFormat(data, path);
    if (name === 'project-overview.md') {
      const actors = [];
      roleLines.length = 0;
      for (const { node } of flatten(splitHeadings(body))) {
        if (!/người dùng|vai trò|roles?|users?/i.test(node.title)) continue;
        for (const table of parseTables(node.content)) {
          table.rows.forEach((row, i) => {
            const actor = cell(row, 0);
            if (!actor || isDash(actor)) return;
            // `node.content` starts on the line after the heading (`node.line`, counted from the start of the body);
            // piece lines count the frontmatter too.
            roleLines.push(node.line + table.rowLines[i] + offset);
            actors.push({
              name: actor,
              description: row
                .slice(1)
                .map((c) => stripTags(c).trim())
                .filter((c) => c && !isDash(c))
                .join(' — '),
            });
          });
        }
        if (actors.length) {
          source.roleRows = actors.map((a, i) => ({ line: roleLines[i], name: a.name }));
          break;
        }
      }
      overview = { body: stripTags(body).trim(), actors };
      overviewKey = sharedKey(root, path);
      continue;
    }
    const h1 = firstH1(body);
    sharedSpecs.push({
      key: sharedKey(root, path),
      name: String(h1?.title ?? data.title ?? name.replace(/\.md$/i, '')),
      logic: stripTags(h1 ? h1.rest : body).trim(),
    });
  }
  const bundle = { sharedSpecs };
  if (overview) bundle.overview = overview;
  const { pieces, unclaimed } = extractProjectPieces({ files: sources });
  bundle.files = sources.map((f) => f.path);
  bundle.complete = false;
  return { bundle: attachProjectPieces(bundle, pieces, { overviewKey, roleLines }), notes, unclaimed, unreadable };
}
