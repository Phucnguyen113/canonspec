import { Editor, getSchema } from '@tiptap/core';
import { describe, expect, it } from 'vitest';
import { specDocToMarkdown, specMarkdownToDoc, type SpecDoc } from '@canonspec/shared';
import { specEditorExtensions } from '@/components/spec-editor-extensions';

// The editor drops whatever its schema cannot hold, so a stored table must survive a trip through
// the same extensions SpecMarkdownField passes.
const schema = getSchema(
  specEditorExtensions({ placeholder: '', language: 'en', onLinkShortcut: () => {}, onRefTrigger: () => {} }),
);

const through = (doc: SpecDoc) => {
  const node = schema.nodeFromJSON(doc);
  node.check();
  return specDocToMarkdown(node.toJSON() as SpecDoc);
};

const table = [
  '| **Role** | Code |',
  '| --- | --- |',
  '| [Admin](https://example.com) | `a \\| b` |',
  '| [@Login](spec:screen/s1) | x \\| y |',
  '|  | last |',
].join('\n');

describe('spec editor tables', () => {
  it('accepts a table with bold, code, a link and a ref in its cells', () => {
    const node = schema.nodeFromJSON(specMarkdownToDoc(table));
    expect(() => node.check()).not.toThrow();
    expect(node.firstChild?.type.name).toBe('table');
  });

  it('gives the canonical table back, cells and marks intact', () => {
    expect(through(specMarkdownToDoc(table))).toBe(table);
  });

  it('holds paragraphs only inside a cell', () => {
    for (const name of ['tableCell', 'tableHeader']) {
      const match = schema.nodes[name].contentMatch;
      expect(match.matchType(schema.nodes.paragraph)).toBeTruthy();
      for (const block of ['bulletList', 'orderedList', 'heading', 'table']) {
        expect(match.matchType(schema.nodes[block]), `${block} in ${name}`).toBeNull();
      }
    }
  });

  // A table in a list item would show as a table but be saved flattened onto the item's line.
  it('rejects a table in a list item', () => {
    const { listItem, paragraph, bulletList, orderedList, table: tableType } = schema.nodes;
    const afterText = listItem.contentMatch.matchType(paragraph)!;
    expect(afterText.matchType(bulletList)).toBeTruthy();
    expect(afterText.matchType(orderedList)).toBeTruthy();
    expect(listItem.contentMatch.matchType(tableType)).toBeNull();
    expect(afterText.matchType(tableType)).toBeNull();
  });

  // Listed after the table so its arrow keys win: a table that starts or ends a field needs a gap
  // cursor, or nothing can be typed before or after it.
  it('adds the gap cursor after the table extensions', () => {
    const names = specEditorExtensions({ placeholder: '', language: 'en' }).map((extension) => extension.name);
    expect(names.indexOf('gapCursor')).toBeGreaterThan(names.indexOf('tableCell'));
  });

  it('leaves a text without a table unchanged', () => {
    const text = '#### Title\n\nSome **bold** text | not a table\n\n- one\n- two';
    expect(through(specMarkdownToDoc(text))).toBe(specDocToMarkdown(specMarkdownToDoc(text)));
    expect(through(specMarkdownToDoc(text))).toBe(text);
  });
});

describe('spec editor code blocks', () => {
  const diagram = '```mermaid\nflowchart LR\n  A["x<br/>y"] --> B\n\n  B --> *C*\n```';
  it.each([diagram, `a\n\n${diagram}\n\n- b`, `> a\n>\n${diagram.replace(/^/gm, '> ').replace(/ $/gm, '')}`])('gives %j back', (text) => {
    expect(through(specMarkdownToDoc(text))).toBe(text);
  });
});

// No DOM here, so the editor stays unmounted: the state, plugins and keymaps are the real ones.
function headless(markdown: string) {
  const updates: string[] = [];
  const editor = new Editor({
    element: null,
    extensions: specEditorExtensions({ placeholder: '', language: 'en' }),
    content: specMarkdownToDoc(markdown),
    onUpdate: ({ editor: e }) => updates.push(specDocToMarkdown(e.getJSON() as SpecDoc)),
  });
  return { editor, updates, markdown: () => specDocToMarkdown(editor.getJSON() as SpecDoc) };
}

/** Puts the caret at the end of the textblock whose text is `text`. */
function caretAfter(editor: Editor, text: string) {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (node.isTextblock && node.textContent === text) at = pos + 1 + node.content.size;
  });
  expect(at, `textblock ${text}`).toBeGreaterThan(-1);
  editor.commands.setTextSelection(at);
}

/** A key press offered to the plugins in ProseMirror's order, as the view would. */
function press(editor: Editor, key: 'Enter' | 'Backspace', modifiers: { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean } = {}) {
  const view = {
    get state() {
      return editor.state;
    },
    dispatch: editor.view.dispatch.bind(editor.view),
    // Backspace is only tried at the start of a line.
    endOfTextblock: () => key === 'Backspace',
  };
  const event = { key, keyCode: key === 'Enter' ? 13 : 8, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...modifiers };
  return editor.extensionManager.plugins.some((plugin) => plugin.props.handleKeyDown?.call(plugin, view as never, event as never));
}

describe('spec editor tables: loading', () => {
  it('does not count a loaded table and mixed headings as an edit', () => {
    const stored = ['# One', '## Two', '#### Four', table, 'after'].join('\n\n');
    const { editor, updates, markdown } = headless(stored);
    caretAfter(editor, 'last');
    expect(updates).toEqual([]);
    expect(markdown()).toBe(stored);
  });
});

describe('spec editor tables: Enter in a cell', () => {
  const grid = '| a | b |\n| --- | --- |\n| c | d |\n| e | f |';

  it('moves to the same column of the next row without changing the text', () => {
    const { editor, updates, markdown } = headless(grid);
    caretAfter(editor, 'b');
    expect(press(editor, 'Enter')).toBe(true);
    expect(editor.state.selection.$from.parent.textContent).toBe('d');
    expect(press(editor, 'Enter')).toBe(true);
    expect(editor.state.selection.$from.parent.textContent).toBe('f');
    expect(updates).toEqual([]);
    expect(markdown()).toBe(grid);
  });

  it('does nothing on the last row', () => {
    const { editor, updates } = headless(grid);
    caretAfter(editor, 'e');
    const before = editor.state.selection.from;
    expect(press(editor, 'Enter')).toBe(true);
    expect(editor.state.selection.from).toBe(before);
    expect(updates).toEqual([]);
  });

  it('breaks the line on Shift-Enter, saved as <br>', () => {
    const { editor, markdown } = headless(grid);
    caretAfter(editor, 'c');
    press(editor, 'Enter', { shiftKey: true });
    editor.view.dispatch(editor.state.tr.insertText('x'));
    expect(markdown()).toBe(grid.replace('| c |', '| c<br>x |'));
  });

  it('leaves Enter and Shift-Enter outside a table as they were', () => {
    const { editor, markdown } = headless('ab');
    caretAfter(editor, 'ab');
    press(editor, 'Enter', { shiftKey: true });
    editor.view.dispatch(editor.state.tr.insertText('c'));
    press(editor, 'Enter');
    editor.view.dispatch(editor.state.tr.insertText('d'));
    expect(markdown()).toBe('ab\nc\n\nd');
  });
});

describe('spec editor list items', () => {
  it('still joins a paragraph to the list above it on Backspace', () => {
    const { editor, markdown } = headless('- a\n\nb');
    editor.commands.setTextSelection(editor.state.doc.content.size - 2);
    press(editor, 'Backspace');
    expect(markdown()).toBe('- ab');
  });
});

describe('spec editor marks', () => {
  const marks = [
    '> Dùng chung, **không chép lại**.\n>\n> - a',
    'Lưu nháp *(bản đầu)* *(Q1, `a/b.md BR-2`)* ~~`M_01`~~ **`JST`**',
    '*xem [@A](spec:screen/s1)*',
    '| Then |\n| --- |\n| **Không lưu.**<br>B8 *(Q1)* ~~B9~~ |',
  ].join('\n\n');

  it('loads and saves quote, italic, strikethrough, code inside them and <br>', () => {
    expect(through(specMarkdownToDoc(marks))).toBe(marks);
    const { updates, markdown } = headless(marks);
    expect(updates).toEqual([]);
    expect(markdown()).toBe(marks);
  });

  it('keeps tables and quotes out of a quote', () => {
    const { blockquote, table: tableType, paragraph } = schema.nodes;
    expect(blockquote.contentMatch.matchType(paragraph)).toBeTruthy();
    expect(blockquote.contentMatch.matchType(tableType)).toBeNull();
    expect(blockquote.contentMatch.matchType(blockquote)).toBeNull();
  });

  it('toggles each mark over code', () => {
    const { editor, markdown } = headless('a `b` c');
    editor.chain().selectAll().toggleStrike().run();
    expect(markdown()).toBe('~~a `b` c~~');
    editor.chain().selectAll().toggleStrike().toggleItalic().run();
    expect(markdown()).toBe('*a `b` c*');
    editor.chain().selectAll().toggleItalic().toggleBlockquote().run();
    expect(markdown()).toBe('> a `b` c');
  });

  // The rule itself, as typed: the text before the caret once the last `*` is in.
  it.each([
    ['*(Q1)*', true],
    ['xem *a b*', true],
    ['*必須 / x *', false],
    ['_id_', false],
    ['名前*と分類*', false],
  ])('typing %s makes an italic: %s', (typed, italic) => {
    const extension = specEditorExtensions({ placeholder: '', language: 'en' }).find((e) => e.name === 'italic')!;
    const { editor } = headless('a');
    const rules = (extension.config as { addInputRules: () => { find: RegExp }[] }).addInputRules.call({ type: editor.schema.marks.italic } as never);
    expect(rules.some((rule) => rule.find.test(typed))).toBe(italic);
  });
});
