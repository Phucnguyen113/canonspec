import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  extractRefs,
  findColumn,
  normalizeText,
  parseFrontmatter,
  parseTables,
  splitHeadings,
  stripTags,
} from '../lib/import/markdown.mjs';

test('normalizeText strips a BOM and turns CRLF and lone CR into LF', () => {
  assert.equal(normalizeText('﻿a\r\nb\rc\n'), 'a\nb\nc\n');
});

test('parseFrontmatter reads scalars, inline lists, dash lists and empty values', () => {
  const text = [
    '---',
    'screen_id: sc0101',
    'title: "Quoted: title"',
    'open_questions: [Q3, Q5]',
    'empty_list: []',
    'release:',
    'depends_on:',
    '  - ../_common/a.md',
    '  - ../_common/b.md',
    'figma: https://example.com/x?node-id=1-2',
    '---',
    '',
    '# Body',
  ].join('\n');
  const { data, body } = parseFrontmatter(text);
  assert.equal(data.screen_id, 'sc0101');
  assert.equal(data.title, 'Quoted: title');
  assert.deepEqual(data.open_questions, ['Q3', 'Q5']);
  assert.deepEqual(data.empty_list, []);
  assert.equal(data.release, null);
  assert.deepEqual(data.depends_on, ['../_common/a.md', '../_common/b.md']);
  assert.equal(data.figma, 'https://example.com/x?node-id=1-2');
  assert.equal(body.trim(), '# Body');
});

test('parseFrontmatter without a frontmatter block returns empty data and the whole text', () => {
  const { data, body } = parseFrontmatter('# Title\n\ntext');
  assert.deepEqual(data, {});
  assert.equal(body, '# Title\n\ntext');
});

test('parseFrontmatter copes with a BOM and CRLF', () => {
  const { data, body } = parseFrontmatter('﻿---\r\nspec_format: ssot\r\n---\r\n# H\r\n');
  assert.equal(data.spec_format, 'ssot');
  assert.equal(body, '# H\n');
});

const DOC = [
  '# Top',
  'intro',
  '## A. First',
  'a text',
  '### A.1 Sub',
  'sub text',
  '## B. Second',
  '```',
  '# not a heading',
  '```',
  'b text',
  '#### Deep',
  'deep text',
].join('\n');

test('splitHeadings builds a tree with own content and 1-based lines', () => {
  const tree = splitHeadings(DOC);
  assert.equal(tree.length, 1);
  const top = tree[0];
  assert.equal(top.title, 'Top');
  assert.equal(top.level, 1);
  assert.equal(top.line, 1);
  assert.equal(top.content.trim(), 'intro');
  assert.deepEqual(top.children.map((c) => c.title), ['A. First', 'B. Second']);
  const a = top.children[0];
  assert.equal(a.content.trim(), 'a text');
  assert.equal(a.children[0].title, 'A.1 Sub');
  assert.equal(a.children[0].line, 5);
  const b = top.children[1];
  assert.ok(b.content.includes('# not a heading'));
  assert.equal(b.children[0].level, 4);
  assert.equal(b.children[0].content.trim(), 'deep text');
});

test('splitHeadings trims full-width spaces in titles', () => {
  const tree = splitHeadings('##　A.　Title　\ntext');
  assert.equal(tree[0].title, 'A.　Title');
  assert.equal(tree[0].level, 2);
});

test('parseTables reads headers, rows and the header line', () => {
  const text = ['intro', '', '| ID | Name |', '|---|---|', '| A1 | One |', '| A2 | Two |', '', 'after'].join('\n');
  const [t] = parseTables(text);
  assert.deepEqual(t.headers, ['ID', 'Name']);
  assert.deepEqual(t.rows, [['A1', 'One'], ['A2', 'Two']]);
  assert.equal(t.line, 3);
});

test('parseTables handles escaped pipes and inline code containing a pipe', () => {
  const text = ['| ID | Text | Code |', '| --- | --- | --- |', '| B2 | a \\| b | `x|y` |'].join('\n');
  const [t] = parseTables(text);
  assert.deepEqual(t.rows[0], ['B2', 'a | b', '`x|y`']);
});

test('parseTables finds several tables and keeps an empty cell', () => {
  const text = ['| A | B |', '|---|---|', '| 1 | |', '', 'x', '', '| C |', '|---|', '| 2 |'].join('\n');
  const tables = parseTables(text);
  assert.equal(tables.length, 2);
  assert.deepEqual(tables[0].rows, [['1', '']]);
  assert.deepEqual(tables[1].headers, ['C']);
});

test('CRLF and BOM text parses to the same headings and tables as LF', () => {
  const lf = ['---', 'a: b', '---', '# H', '| X | Y |', '|---|---|', '| 1 | 2 |', '## S', 'text'].join('\n');
  const crlf = '﻿' + lf.replace(/\n/g, '\r\n');
  const a = parseFrontmatter(lf);
  const b = parseFrontmatter(crlf);
  assert.deepEqual(b.data, a.data);
  assert.deepEqual(splitHeadings(b.body), splitHeadings(a.body));
  assert.deepEqual(parseTables(b.body), parseTables(a.body));
  // The toolkit also normalises raw input directly.
  assert.deepEqual(parseTables(crlf), parseTables(lf));
  assert.deepEqual(splitHeadings(crlf), splitHeadings(lf));
});

test('findColumn matches the first header containing any keyword, case-insensitively', () => {
  const headers = ['AC', 'Quy tắc (BR-n)', 'Given (điều kiện)', 'When', 'Then'];
  assert.equal(findColumn(headers, 'given'), 2);
  assert.equal(findColumn(headers, 'nope', 'THEN'), 4);
  assert.equal(findColumn(headers, 'missing'), -1);
});

test('stripTags removes anchor tags', () => {
  assert.equal(stripTags('**BR-1. Name.**<a id="br-1"></a> text'), '**BR-1. Name.** text');
  assert.equal(stripTags('x <a id="ui-2"></a>y'), 'x y');
});

test('extractRefs finds anchor, common and question references', () => {
  const text =
    'See [Ghép · BR-1](#br-1) and [Nút · UI-2](#ui-2). Rule *(_common/loan-rules.md BR-3)*. Source *(B1, Q12, Q13)*.';
  const refs = extractRefs(text);
  assert.deepEqual(
    refs.map((r) => [r.kind, r.target, r.label]),
    [
      ['anchor', 'br-1', 'Ghép · BR-1'],
      ['anchor', 'ui-2', 'Nút · UI-2'],
      ['common', '_common/loan-rules', 'BR-3'],
      ['question', 'Q12', undefined],
      ['question', 'Q13', undefined],
    ],
  );
  assert.equal(refs[0].raw, '[Ghép · BR-1](#br-1)');
});

test('extractRefs ignores plain links and plain text', () => {
  assert.deepEqual(extractRefs('[doc](glossary.md) and Q12 and *(B1)*'), []);
});

test('parseTables splits a row whose cells hold a link and an <a id> tag', () => {
  const [t] = parseTables(
    ['| ID | Name | Behaviour |', '|---|---|---|', '| <a id="b1"></a>B1 | [Rule · BR-1](#br-1) | see `a | b` |'].join('\n'),
  );
  assert.equal(t.rows[0].length, 3);
  assert.equal(stripTags(t.rows[0][0]), 'B1');
  assert.equal(t.rows[0][1], '[Rule · BR-1](#br-1)');
  assert.equal(t.rows[0][2], 'see `a | b`');
});

test('parseTables: a lone backtick does not swallow the remaining pipes', () => {
  const [t] = parseTables(['| A | B | C |', '|---|---|---|', '| x` | y | z |'].join('\n'));
  assert.deepEqual(t.rows[0], ['x`', 'y', 'z']);
});

test('parseTables: rows after blank lines with the header\'s cell count continue the table, with their lines', () => {
  const text = [
    '| AC | Given | Then |', // 1
    '|---|---|---|',
    '| AC-1 | a | b |', // 3
    '',
    '| AC-2 | c | d |', // 5
    '',
    '',
    '| AC-3 | e | f |', // 8
    '| AC-4 | g | h |', // 9
    '',
    'after',
  ].join('\n');
  const tables = parseTables(text);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].rows.map((r) => r[0]), ['AC-1', 'AC-2', 'AC-3', 'AC-4']);
  assert.deepEqual(tables[0].rowLines, [3, 5, 8, 9]);
});

test('parseTables: a headed table, another cell count, a heading or fenced lines never join', () => {
  // A second table with its own header + separator is a new table.
  const two = parseTables(['| A | B |', '|---|---|', '| 1 | 2 |', '', '| C | D |', '|---|---|', '| 3 | 4 |'].join('\n'));
  assert.deepEqual(two.map((t) => [t.headers, t.rows, t.rowLines]), [
    [['A', 'B'], [['1', '2']], [3]],
    [['C', 'D'], [['3', '4']], [7]],
  ]);
  // A row with another number of cells is not part of the table.
  const [wide] = parseTables(['| A | B |', '|---|---|', '| 1 | 2 |', '', '| 3 | 4 | 5 |'].join('\n'));
  assert.deepEqual(wide.rows, [['1', '2']]);
  // A heading in between ends the table: the rows under it belong to no table.
  const headed = parseTables(['| A | B |', '|---|---|', '| 1 | 2 |', '', '#### Next', '', '| 3 | 4 |'].join('\n'));
  assert.deepEqual(headed.map((t) => t.rows), [[['1', '2']]]);
  // Lines in fenced code never join, even with the same cell count.
  const fenced = parseTables(['| A | B |', '|---|---|', '| 1 | 2 |', '', '```', '| 3 | 4 |', '```', '', '| 5 | 6 |'].join('\n'));
  assert.deepEqual(fenced.map((t) => t.rows), [[['1', '2']]]);
  // A lone separator line after a blank is not a row.
  const [sep] = parseTables(['| A | B |', '|---|---|', '| 1 | 2 |', '', '|---|---|'].join('\n'));
  assert.deepEqual(sep.rows, [['1', '2']]);
});

test('parseTables: rows after a note line or a prose paragraph continue the table; the prose is no row', () => {
  const text = [
    '| Q | Text |', // 1
    '|---|---|',
    '| Q1 | a |', // 3
    '> note', // 4
    '| Q2 | b |', // 5
    '',
    'A paragraph of prose between the rows, with a list:', // 7
    '- point one',
    '',
    '| Q3 | c |', // 10
    '| Q4 | d |', // 11
  ].join('\n');
  const tables = parseTables(text);
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].rows, [['Q1', 'a'], ['Q2', 'b'], ['Q3', 'c'], ['Q4', 'd']]);
  assert.deepEqual(tables[0].rowLines, [3, 5, 10, 11]);
  // Prose then a real table (header + separator): a new table, not more rows.
  const two = parseTables(['| A | B |', '|---|---|', '| 1 | 2 |', '', 'prose', '', '| C | D |', '|---|---|', '| 3 | 4 |'].join('\n'));
  assert.deepEqual(two.map((t) => t.rows), [[['1', '2']], [['3', '4']]]);
});
