import type { Editor, Extensions } from '@tiptap/core';
import { Extension, markInputRule, markPasteRule, textblockTypeInputRule, wrappingInputRule } from '@tiptap/core';
import type { ResolvedPos } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state';
import { TableMap } from '@tiptap/pm/tables';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import HardBreak from '@tiptap/extension-hard-break';
import Bold from '@tiptap/extension-bold';
import Italic from '@tiptap/extension-italic';
import Strike from '@tiptap/extension-strike';
import Blockquote from '@tiptap/extension-blockquote';
import Code from '@tiptap/extension-code';
import Heading from '@tiptap/extension-heading';
import Link from '@tiptap/extension-link';
import { BulletList, ListItem, ListKeymap, OrderedList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Gapcursor, Placeholder, UndoRedo } from '@tiptap/extensions';
import { SpecCodeBlock } from '@/components/spec-code-block';
import { SpecRef } from '@/components/spec-ref-node';

// The editor's schema IS the spec-logic Markdown subset (packages/shared/spec-markdown.ts): no
// StarterKit, so images and rules cannot be typed or pasted in -- ProseMirror drops what the schema cannot hold. Adding a node here without teaching
// spec-markdown-doc.ts to serialize it would silently lose content on save.
//
// Tables load from stored Markdown (or a paste) and their cells are edited in place; there is no
// button to insert one. A cell holds paragraphs only: it is saved as one line (a line break in it
// as `<br>`), so a list, heading or nested table has nowhere to go.

/** Same allowlist as the parser's link rule; anything else never becomes a link. */
export const SAFE_LINK_RE = /^(?:https?:|mailto:)/i;

function listItemDepth($pos: ResolvedPos): number {
  let depth = 0;
  for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name === 'listItem') depth++;
  return depth;
}

/** Whether the list item holding the cursor already has a list nested in it. */
function itemHasSubList($pos: ResolvedPos): boolean {
  for (let d = $pos.depth; d > 0; d--) {
    const node = $pos.node(d);
    if (node.type.name !== 'listItem') continue;
    let found = false;
    node.forEach((child) => {
      if (child.type.name === 'bulletList' || child.type.name === 'orderedList') found = true;
    });
    return found;
  }
  return false;
}

// One nesting level, matching the parser's clamp: Tab on an already nested item -- or on a
// top-level item that already has children, which sinkListItem would push two levels deep --
// does nothing (and is swallowed, so focus does not jump out of the editor). An item holds its
// line and nested lists only: anything else, a pasted table included, would be saved flattened.
// `paragraph+`, not one paragraph: Backspace and Delete join two lines by putting both in one item
// first, and without that step a paragraph after a list can never be joined to it.
const SpecListItem = ListItem.extend({
  content: 'paragraph+ (bulletList | orderedList)*',
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Tab: () => {
        const { $from } = this.editor.state.selection;
        if (listItemDepth($from) >= 2 || itemHasSubList($from)) return true;
        return this.editor.commands.sinkListItem(this.name);
      },
    };
  },
});

// Only `- ` starts a bullet list. Tiptap's default rule also takes `* ` and `+ `, which the
// parser keeps literal (legacy text such as "* bắt buộc"). The ordered-list rule (`1. `) is
// Tiptap's own and matches the parser.
const SpecBulletList = BulletList.extend({
  addInputRules() {
    return [wrappingInputRule({ find: /^\s*(-)\s$/, type: this.type })];
  },
});

// Every heading level is accepted and kept, so a stored `#` or `##` is saved back as it was (a
// pasted <h1>..<h6> keeps its level too). Typing `#`..`###### ` always makes level 4 -- the one level the toolbar button toggles --
// so the button never turns an h1 into a look-alike h4 on its first click.
const SpecHeading = Heading.extend({
  addInputRules() {
    return [textblockTypeInputRule({ find: /^(#{1,6})\s$/, type: this.type, getAttributes: () => ({ level: 4 }) })];
  },
});

// Tiptap's own rules also take `_x_` (an identifier here) and `*x *`, which would eat the marks of
// "*必須 / x *". Only what the parser reads as italic is turned into one while typing or pasting.
const SpecItalic = Italic.extend({
  addInputRules() {
    return [markInputRule({ find: /(?:^|\s)(\*([^*\s](?:[^*]*[^*\s])?)\*)$/, type: this.type })];
  },
  addPasteRules() {
    return [markPasteRule({ find: /(?:^|\s)(\*([^*\s](?:[^*\n]*[^*\s])?)\*)(?=\s|$)/g, type: this.type })];
  },
});

// Tiptap's code excludes every other mark. Spec text strikes out and cites code (`~~`M_01`~~`,
// `*(`file.md BR-2`)*`), and saving would lose that mark around it.
const SpecCode = Code.extend({ excludes: 'code' });

// What a quote may hold, as the parser reads it: no table and no quote inside a quote.
const SpecBlockquote = Blockquote.extend({ content: '(paragraph | heading | bulletList | orderedList | codeBlock)+' });

const LinkShortcut = Extension.create<{ onLinkShortcut?: () => void }>({
  name: 'specLinkShortcut',
  addOptions() {
    return { onLinkShortcut: undefined };
  },
  addKeyboardShortcuts() {
    return {
      'Mod-k': () => {
        if (!this.options.onLinkShortcut) return false;
        this.options.onLinkShortcut();
        return true;
      },
    };
  },
});

// Typing `@` at the start of a word opens the ref picker. The `@` itself is still inserted:
// picking a target replaces it, cancelling leaves it -- so "email@host" and a stray `@` behave
// exactly as before. Mid-word `@` never triggers, nor does one in a code block, which holds no refs.
const RefTrigger = Extension.create<{ onRefTrigger?: () => void }>({
  name: 'specRefTrigger',
  addOptions() {
    return { onRefTrigger: undefined };
  },
  addProseMirrorPlugins() {
    const { onRefTrigger } = this.options;
    if (!onRefTrigger) return [];
    return [
      new Plugin({
        key: new PluginKey('specRefTrigger'),
        props: {
          handleTextInput(view, from, _to, text) {
            if (text !== '@' || view.state.doc.resolve(from).parent.type.spec.code) return false;
            const before = from > 0 ? view.state.doc.textBetween(from - 1, from, '\n', '\n') : '';
            if (before && !/\s/.test(before)) return false;
            queueMicrotask(onRefTrigger);
            return false;
          },
        },
      }),
    ];
  },
});

/** Depth of the table cell holding `$pos`, or null outside a table. */
function cellDepth($pos: ResolvedPos): number | null {
  for (let d = $pos.depth; d > 0; d--) {
    const role = $pos.node(d).type.spec.tableRole;
    if (role === 'cell' || role === 'header_cell') return d;
  }
  return null;
}

/** Enter in a cell: the caret goes to the same column of the next row. False outside a table. */
function enterInCell(editor: Editor): boolean {
  const { state, view } = editor;
  const { $head } = state.selection;
  const depth = cellDepth($head);
  if (depth === null) return false;
  const table = $head.node(depth - 2);
  const tableStart = $head.start(depth - 2);
  const map = TableMap.get(table);
  const { left, bottom } = map.findCell($head.before(depth) - tableStart);
  if (bottom < map.height) {
    const pos = map.map[bottom * map.width + left];
    const end = tableStart + pos + table.nodeAt(pos)!.nodeSize - 1;
    view.dispatch(state.tr.setSelection(Selection.near(state.doc.resolve(end), -1)).scrollIntoView());
  }
  return true;
}

// Enter in a cell moves down a row; Shift-Enter breaks the line, as in a spreadsheet. Above the
// list and paragraph Enter handlers by priority.
const SpecTableKeys = Extension.create({
  name: 'specTableKeys',
  priority: 1000,
  addKeyboardShortcuts() {
    return { Enter: () => enterInCell(this.editor) };
  },
});

const SpecTableHeader = TableHeader.extend({ content: 'paragraph+' });
const SpecTableCell = TableCell.extend({ content: 'paragraph+' });

export function specEditorExtensions({
  placeholder,
  onLinkShortcut,
  onRefTrigger,
  language,
  diagramError = '',
}: {
  placeholder: string;
  onLinkShortcut?: () => void;
  onRefTrigger?: () => void;
  language: string;
  diagramError?: string;
}): Extensions {
  return [
    Document,
    Paragraph,
    Text,
    HardBreak,
    Bold,
    SpecItalic,
    Strike,
    SpecCode,
    SpecBlockquote,
    SpecCodeBlock.configure({ diagramError }),
    SpecHeading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    SpecBulletList,
    OrderedList,
    SpecListItem,
    ListKeymap,
    Table.configure({ resizable: false }),
    TableRow,
    SpecTableHeader,
    SpecTableCell,
    SpecTableKeys,
    // A caret position before or after a table that starts or ends the field. It must stay below
    // the table extensions: later ones get the keys first, and prosemirror-tables' arrows would
    // otherwise pull the caret back into the table. (Not TrailingNode: its appended paragraph
    // would count as an edit and rewrite a field nobody touched.)
    Gapcursor,
    Link.configure({
      openOnClick: false,
      autolink: false,
      isAllowedUri: (url) => SAFE_LINK_RE.test(url),
      HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer', class: null },
    }),
    Placeholder.configure({ placeholder }),
    UndoRedo,
    LinkShortcut.configure({ onLinkShortcut }),
    // Always in the schema, provider or not: content holding refs must load, or ProseMirror
    // would drop them and the next save would delete them.
    SpecRef.configure({ language }),
    RefTrigger.configure({ onRefTrigger }),
  ];
}
