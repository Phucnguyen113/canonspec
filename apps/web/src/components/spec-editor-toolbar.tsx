'use client';

import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { useEditorState, type Editor } from '@tiptap/react';
import { formatRefTargetLabel, type SpecRefTarget } from '@canonspec/shared';
import { SAFE_LINK_RE } from '@/components/spec-editor-extensions';
import { useSpecRefs } from '@/components/spec-ref-context';
import { SpecRefPicker } from '@/components/spec-ref-picker';

type ToolKey = 'bold' | 'italic' | 'strike' | 'code' | 'quote' | 'bulletList' | 'numberedList' | 'heading' | 'link' | 'reference' | 'undo' | 'redo';

// Icon paths from Lucide (ISC license), inlined so the toolbar adds no icon dependency.
const ICON_PATHS: Record<ToolKey, string[]> = {
  bold: ['M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8'],
  italic: ['M19 4h-9', 'M14 20H5', 'M15 4 9 20'],
  strike: ['M16 4H9a3 3 0 0 0-2.83 4', 'M14 12a4 4 0 0 1 0 8H6', 'M4 12h16'],
  // Lucide "text-quote".
  quote: ['M17 5H3', 'M21 12H8', 'M21 19H8', 'M3 12v7'],
  code: ['m16 18 6-6-6-6', 'm8 6-6 6 6 6'],
  bulletList: ['M3 5h.01', 'M3 12h.01', 'M3 19h.01', 'M8 5h13', 'M8 12h13', 'M8 19h13'],
  numberedList: ['M10 12h11', 'M10 18h11', 'M10 6h11', 'M4 10h2', 'M4 6h1v4', 'M6 18H4c0-1 2-2 2-3s-1-1.5-2-1'],
  heading: ['M6 12h12', 'M6 20V4', 'M18 20V4'],
  link: ['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'],
  // Lucide "at-sign".
  reference: ['M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8', 'M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8'],
  undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5 5.5 5.5 0 0 1-5.5 5.5H11'],
  redo: ['m15 14 5-5-5-5', 'M20 9H9.5A5.5 5.5 0 0 0 4 14.5 5.5 5.5 0 0 0 9.5 20H13'],
};

const SHORTCUTS: Partial<Record<ToolKey, string>> = {
  bold: '⌘/Ctrl+B',
  italic: '⌘/Ctrl+I',
  strike: '⌘/Ctrl+Shift+S',
  quote: '⌘/Ctrl+Shift+B',
  code: '⌘/Ctrl+E',
  link: '⌘/Ctrl+K',
  undo: '⌘/Ctrl+Z',
  redo: '⌘/Ctrl+Shift+Z',
};

function ToolButton({
  tool,
  label,
  active,
  disabled,
  hideTooltip,
  onClick,
}: {
  tool: ToolKey;
  label: string;
  active?: boolean;
  disabled?: boolean;
  /** The tooltip hangs below the button, over the link row when that is open. */
  hideTooltip?: boolean;
  onClick: () => void;
}) {
  const shortcut = SHORTCUTS[tool];
  return (
    <span className="group relative">
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        // Keep the editor's selection: a mousedown on a button would otherwise blur it first.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        className={`flex size-7 items-center justify-center rounded-md transition-colors duration-100 disabled:pointer-events-none disabled:opacity-40 ${
          active ? 'bg-accent-soft text-accent-text' : 'text-ink-muted hover:bg-surface-2 hover:text-ink'
        }`}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {ICON_PATHS[tool].map((d) => (
            <path key={d} d={d} />
          ))}
        </svg>
      </button>
      {!hideTooltip && (
        <span
          role="tooltip"
          className="pointer-events-none absolute top-full left-1/2 z-20 mt-1 -translate-x-1/2 rounded bg-ink px-1.5 py-0.5 text-[11px] font-normal whitespace-nowrap text-surface opacity-0 transition-opacity delay-300 duration-150 group-focus-within:opacity-100 group-hover:opacity-100"
        >
          {shortcut ? `${label} · ${shortcut}` : label}
        </span>
      )}
    </span>
  );
}

function Separator() {
  return <span aria-hidden="true" className="mx-1 h-4 w-px bg-line" />;
}

export function SpecEditorToolbar({
  editor,
  linkShortcut: linkShortcutRef,
  refShortcut: refShortcutRef,
  language,
}: {
  editor: Editor | null;
  // The active language tab: an inserted ref is labelled in it.
  language: string;
  linkShortcut: RefObject<(() => void) | null>;
  refShortcut: RefObject<((fromAt: boolean) => void) | null>;
}) {
  const refs = useSpecRefs();
  const [refOpen, setRefOpen] = useState<null | { fromAt: boolean }>(null);
  const t = useTranslations('SpecMarkdown');
  const urlId = useId();
  const urlRef = useRef<HTMLInputElement>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [linkError, setLinkError] = useState(false);

  const state = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            bold: e.isActive('bold'),
            italic: e.isActive('italic'),
            strike: e.isActive('strike'),
            quote: e.isActive('blockquote'),
            code: e.isActive('code'),
            bulletList: e.isActive('bulletList'),
            orderedList: e.isActive('orderedList'),
            heading: e.isActive('heading'),
            link: e.isActive('link'),
            canUndo: e.can().undo(),
            canRedo: e.can().redo(),
          }
        : null,
  });

  const openLink = () => {
    if (!editor) return;
    setRefOpen(null);
    const href = editor.getAttributes('link').href;
    setUrl(typeof href === 'string' ? href : 'https://');
    setLinkError(false);
    setLinkOpen(true);
  };

  // ⌘K inside the editor reaches the toolbar through this ref (see specEditorExtensions).
  // Reassigning a ref during render is a side effect and is flagged by react-hooks/refs; an
  // effect with no dependency array keeps `linkShortcutRef.current` current after every render
  // without writing to it while rendering.
  useEffect(() => {
    linkShortcutRef.current = openLink;
  });

  const openRef = (fromAt: boolean) => {
    if (!editor || !refs) return;
    setLinkOpen(false);
    setRefOpen({ fromAt });
  };

  useEffect(() => {
    refShortcutRef.current = openRef;
  });

  const closeRef = () => {
    setRefOpen(null);
    editor?.commands.focus();
  };

  const insertRef = (target: SpecRefTarget) => {
    if (!editor) return;
    refs?.register(target);
    // Formatted here, not left to the save-time refLabel: register() is async, so the first
    // onUpdate after the insert would not find the target and would store target.label as-is.
    const label = refs ? formatRefTargetLabel(target, language, refs.languages) : target.label;
    const { from } = editor.state.selection;
    const chain = editor.chain().focus();
    // Opened by typing `@`: that `@` becomes the chip.
    if (refOpen?.fromAt && from > 0 && editor.state.doc.textBetween(from - 1, from) === '@') chain.deleteRange({ from: from - 1, to: from });
    chain
      .insertContent([
        { type: 'specRef', attrs: { kind: target.kind, id: target.id, label } },
        { type: 'text', text: ' ' },
      ])
      .run();
    setRefOpen(null);
  };

  useEffect(() => {
    if (linkOpen) urlRef.current?.select();
  }, [linkOpen]);

  const closeLink = () => {
    setLinkOpen(false);
    editor?.commands.focus();
  };

  const applyLink = () => {
    if (!editor) return;
    const href = url.trim();
    if (!SAFE_LINK_RE.test(href)) {
      setLinkError(true);
      return;
    }
    if (editor.state.selection.empty && !editor.isActive('link')) {
      editor.chain().focus().insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] }).run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    }
    setLinkOpen(false);
  };

  const removeLink = () => {
    editor?.chain().focus().extendMarkRange('link').unsetLink().run();
    setLinkOpen(false);
  };

  const run = (command: (e: Editor) => void) => () => {
    if (editor) command(editor);
  };

  // Any heading level counts as active (a pasted <h1>, Mod-Alt-1, ...), so the click clears
  // whichever level it is instead of toggling level 4 -- which would turn an h1 into a
  // look-alike h4 and seem to do nothing.
  const toggleHeading = (e: Editor) => {
    if (e.isActive('heading')) e.chain().focus().setParagraph().run();
    else e.chain().focus().setHeading({ level: 4 }).run();
  };

  return (
    <div className="border-b border-line">
      <div role="toolbar" aria-label={t('toolbarLabel')} className="flex flex-wrap items-center gap-0.5 px-1.5 py-1">
        <ToolButton hideTooltip={linkOpen} tool="bold" label={t('bold')} active={state?.bold} disabled={!editor} onClick={run((e) => e.chain().focus().toggleBold().run())} />
        <ToolButton hideTooltip={linkOpen} tool="italic" label={t('italic')} active={state?.italic} disabled={!editor} onClick={run((e) => e.chain().focus().toggleItalic().run())} />
        <ToolButton hideTooltip={linkOpen} tool="strike" label={t('strike')} active={state?.strike} disabled={!editor} onClick={run((e) => e.chain().focus().toggleStrike().run())} />
        <ToolButton hideTooltip={linkOpen} tool="code" label={t('code')} active={state?.code} disabled={!editor} onClick={run((e) => e.chain().focus().toggleCode().run())} />
        <Separator />
        <ToolButton hideTooltip={linkOpen} tool="bulletList" label={t('bulletList')} active={state?.bulletList} disabled={!editor} onClick={run((e) => e.chain().focus().toggleBulletList().run())} />
        <ToolButton hideTooltip={linkOpen} tool="numberedList" label={t('numberedList')} active={state?.orderedList} disabled={!editor} onClick={run((e) => e.chain().focus().toggleOrderedList().run())} />
        <ToolButton hideTooltip={linkOpen} tool="quote" label={t('quote')} active={state?.quote} disabled={!editor} onClick={run((e) => e.chain().focus().toggleBlockquote().run())} />
        <Separator />
        <ToolButton hideTooltip={linkOpen} tool="heading" label={t('heading')} active={state?.heading} disabled={!editor} onClick={run(toggleHeading)} />
        <ToolButton hideTooltip={linkOpen} tool="link" label={t('link')} active={state?.link} disabled={!editor} onClick={openLink} />
        {refs && (
          <ToolButton hideTooltip={linkOpen || refOpen !== null} tool="reference" label={t('reference')} disabled={!editor} onClick={() => openRef(false)} />
        )}
        <span className="ml-auto flex items-center gap-0.5">
          <ToolButton hideTooltip={linkOpen} tool="undo" label={t('undo')} disabled={!state?.canUndo} onClick={run((e) => e.chain().focus().undo().run())} />
          <ToolButton hideTooltip={linkOpen} tool="redo" label={t('redo')} disabled={!state?.canRedo} onClick={run((e) => e.chain().focus().redo().run())} />
        </span>
      </div>

      {linkOpen && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-2 py-1.5">
          <label htmlFor={urlId} className="sr-only">
            {t('linkUrlLabel')}
          </label>
          <input
            id={urlId}
            ref={urlRef}
            value={url}
            inputMode="url"
            aria-invalid={linkError}
            onChange={(e) => {
              setUrl(e.target.value);
              setLinkError(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                // Inside a <form>: Enter would submit the whole item.
                e.preventDefault();
                applyLink();
              } else if (e.key === 'Escape') {
                // The modal closes on a window-level Escape listener registered without a capture
                // flag (bubble phase). React's synthetic stopPropagation() also calls the native
                // event's stopPropagation() at the point the event reaches React's root-level
                // delegated listener during the real bubble phase, so it stops the event before
                // it reaches document/window. That is sufficient here because the modal's
                // listener is bubble-phase, not capture-phase; a capture-phase listener would run
                // before this handler and would need a different fix.
                e.preventDefault();
                e.stopPropagation();
                closeLink();
              }
            }}
            className="input input-sm min-w-48 flex-1"
          />
          <button type="button" onClick={applyLink} className="btn btn-sm btn-primary">
            {t('linkApply')}
          </button>
          {state?.link && (
            <button type="button" onClick={removeLink} className="btn btn-sm btn-ghost">
              {t('linkRemove')}
            </button>
          )}
          <button type="button" onClick={closeLink} className="btn btn-sm btn-ghost">
            {t('linkCancel')}
          </button>
          {linkError && (
            <p role="alert" className="w-full text-xs text-danger-text">
              {t('linkInvalid')}
            </p>
          )}
        </div>
      )}

      {refOpen && <SpecRefPicker onPick={insertRef} onCancel={closeRef} />}
    </div>
  );
}
