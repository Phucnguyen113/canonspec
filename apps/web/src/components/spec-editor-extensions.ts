import type { Extensions } from '@tiptap/core';
import { Extension, textblockTypeInputRule, wrappingInputRule } from '@tiptap/core';
import type { ResolvedPos } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import HardBreak from '@tiptap/extension-hard-break';
import Bold from '@tiptap/extension-bold';
import Code from '@tiptap/extension-code';
import Heading from '@tiptap/extension-heading';
import Link from '@tiptap/extension-link';
import { BulletList, ListItem, ListKeymap, OrderedList } from '@tiptap/extension-list';
import { Placeholder, UndoRedo } from '@tiptap/extensions';
import { SpecRef } from '@/components/spec-ref-node';

// The editor's schema IS the spec-logic Markdown subset (packages/shared/spec-markdown.ts): no
// StarterKit, so italics, tables, images, blockquotes and code blocks cannot be typed or pasted
// in -- ProseMirror drops what the schema cannot hold. Adding a node here without teaching
// spec-markdown-doc.ts to serialize it would silently lose content on save.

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
// does nothing (and is swallowed, so focus does not jump out of the editor).
const SpecListItem = ListItem.extend({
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

// Every heading level is accepted (pasted <h1>..<h6> keep their text) and serialized as `####`,
// but typing `#`..`###### ` always makes level 4 -- the one level the toolbar button toggles --
// so the button never turns an h1 into a look-alike h4 on its first click.
const SpecHeading = Heading.extend({
  addInputRules() {
    return [textblockTypeInputRule({ find: /^(#{1,6})\s$/, type: this.type, getAttributes: () => ({ level: 4 }) })];
  },
});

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
// exactly as before. Mid-word `@` never triggers.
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
            if (text !== '@') return false;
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

export function specEditorExtensions({
  placeholder,
  onLinkShortcut,
  onRefTrigger,
  language,
}: {
  placeholder: string;
  onLinkShortcut?: () => void;
  onRefTrigger?: () => void;
  language: string;
}): Extensions {
  return [
    Document,
    Paragraph,
    Text,
    HardBreak,
    Bold,
    Code,
    SpecHeading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    SpecBulletList,
    OrderedList,
    SpecListItem,
    ListKeymap,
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
