'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { formatRefTargetLabel, refKey, specDocToMarkdown, specLanguageLabel, specMarkdownToDoc, type LocMap, type SpecDoc } from '@screen-spec/shared';
import { specEditorExtensions } from '@/components/spec-editor-extensions';
import { SpecEditorToolbar } from '@/components/spec-editor-toolbar';
import { useSpecRefs } from '@/components/spec-ref-context';

/** One language's editor. Owns nothing but the Tiptap instance: the text lives in the parent.
 *
 * Tiptap captures `onUpdate` when the editor is created, so every callback goes through a ref --
 * otherwise typing in one language would write a stale copy of the others. */
function LanguageEditor({
  language,
  text,
  readOnly,
  hidden,
  placeholder,
  ariaLabel,
  onChange,
  onEditor,
  onLinkShortcut,
  onRefTrigger,
}: {
  language: string;
  text: string;
  readOnly: boolean;
  hidden: boolean;
  placeholder: string;
  ariaLabel: string;
  onChange: (markdown: string) => void;
  onEditor: (language: string, editor: Editor | null) => void;
  onLinkShortcut: () => void;
  onRefTrigger: () => void;
}) {
  const onChangeRef = useRef(onChange);
  const onLinkShortcutRef = useRef(onLinkShortcut);
  const onRefTriggerRef = useRef(onRefTrigger);
  const refs = useSpecRefs();
  const refsRef = useRef(refs);
  useEffect(() => {
    onChangeRef.current = onChange;
    onLinkShortcutRef.current = onLinkShortcut;
    onRefTriggerRef.current = onRefTrigger;
    refsRef.current = refs;
  });
  // The last string this editor produced (or was loaded with). An external `text` that differs
  // from it is a real outside change (a controlled parent reset) and is loaded into the editor.
  const lastText = useRef(text);
  const editor = useEditor({
    // The closure reads the ref only when Mod-k is pressed, never during render.
    // eslint-disable-next-line react-hooks/refs
    extensions: specEditorExtensions({
      placeholder,
      language,
      onLinkShortcut: () => onLinkShortcutRef.current(),
      onRefTrigger: () => onRefTriggerRef.current(),
    }),
    content: specMarkdownToDoc(text),
    editable: !readOnly,
    immediatelyRender: false,
    editorProps: { attributes: { class: 'spec-editor', 'aria-label': ariaLabel } },
    // Fires only for document changes after creation -- loading `content` does not -- so the
    // first call is the user's first edit. Until then the parent keeps the original bytes.
    onUpdate: ({ editor: e }) => {
      // Live labels go in only here -- i.e. only for a language the author edited. An untouched
      // language keeps its stored bytes, stale label included (Review Focus 3).
      const current = refsRef.current;
      const markdown = specDocToMarkdown(
        e.getJSON() as SpecDoc,
        current
          ? {
              refLabel: (kind, id, stored) => {
                const target = current.targets[refKey(kind, id)];
                return target ? formatRefTargetLabel(target, language, current.languages) : stored;
              },
            }
          : {},
      );
      lastText.current = markdown;
      onChangeRef.current(markdown);
    },
  });

  useEffect(() => {
    if (!editor || text === lastText.current) return;
    lastText.current = text;
    editor.commands.setContent(specMarkdownToDoc(text), { emitUpdate: false });
  }, [editor, text]);

  // setEditable emits "update" by default (tiptap core 3.31.3) even though the doc is unchanged,
  // which would mark every language as edited on mount. Suppress it, and skip no-op calls.
  useEffect(() => {
    if (editor && editor.isEditable !== !readOnly) editor.setEditable(!readOnly, false);
  }, [editor, readOnly]);

  useEffect(() => {
    onEditor(language, editor);
    return () => onEditor(language, null);
  }, [editor, language, onEditor]);

  return (
    <div hidden={hidden}>
      <EditorContent editor={editor} />
    </div>
  );
}

/** The spec-logic editor: one card per field, a tab per spec language, WYSIWYG body.
 *
 * The stored value stays the Markdown string (packages/shared/spec-markdown.ts). Each language
 * submits its ORIGINAL string until the author edits that language, and only then the canonical
 * serialization -- so opening and saving an item never rewrites text nobody touched.
 *
 * Controlled with `value` + `onChange` (shared-spec dialogs), uncontrolled from `defaultValue`
 * (the item modal, read back through hidden `<namePrefix>_<lang>` inputs by locFromForm). */
export function SpecMarkdownField({
  label,
  languages,
  primaryLanguage,
  namePrefix,
  value,
  defaultValue,
  onChange,
  readOnly = false,
  required = false,
  initialLanguage,
}: {
  label?: string;
  languages: string[];
  primaryLanguage?: string;
  namePrefix?: string;
  value?: LocMap;
  defaultValue?: LocMap;
  onChange?: (next: LocMap) => void;
  readOnly?: boolean;
  required?: boolean;
  /** The tab open on mount; a reader page passes its content language. Defaults to the primary. */
  initialLanguage?: string;
}) {
  const t = useTranslations('SpecMarkdown');
  const isControlled = value !== undefined;
  const [local, setLocal] = useState<LocMap>(defaultValue ?? {});
  const texts = value ?? local;
  const [active, setActive] = useState(
    initialLanguage && languages.includes(initialLanguage) ? initialLanguage : (primaryLanguage ?? languages[0]),
  );
  const [missingPrimary, setMissingPrimary] = useState(false);
  const [editors, setEditors] = useState<Record<string, Editor | null>>({});
  const linkShortcut = useRef<(() => void) | null>(null);
  const refShortcut = useRef<((fromAt: boolean) => void) | null>(null);

  const textsRef = useRef(texts);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    textsRef.current = texts;
    onChangeRef.current = onChange;
  });

  const handleChange = useCallback(
    (language: string, markdown: string) => {
      const next = { ...textsRef.current, [language]: markdown };
      textsRef.current = next;
      if (!isControlled) setLocal(next);
      onChangeRef.current?.(next);
      if (language === primaryLanguage && markdown.trim()) setMissingPrimary(false);
    },
    [isControlled, primaryLanguage],
  );

  const handleEditor = useCallback((language: string, editor: Editor | null) => {
    setEditors((prev) => (prev[language] === editor ? prev : { ...prev, [language]: editor }));
  }, []);

  const primaryText = primaryLanguage ? (texts[primaryLanguage] ?? '') : '';

  return (
    <div className="field">
      {label && <span>{label}</span>}
      <div
        className={`rounded-lg border transition-[border-color,box-shadow] duration-150 ${
          missingPrimary ? 'border-danger-text' : 'border-line-strong'
        } ${readOnly ? 'bg-surface-2' : 'bg-surface focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/25'}`}
      >
        <div role="tablist" aria-label={label ?? t('languagesLabel')} className="flex flex-wrap items-end gap-1 border-b border-line px-2">
          {languages.map((language) => {
            const selected = language === active;
            const empty = !(texts[language] ?? '').trim();
            return (
              <button
                key={language}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActive(language)}
                className={`-mb-px inline-flex items-center gap-1.5 border-b-2 px-2.5 py-2 text-[13px] transition-colors duration-150 ${
                  selected ? 'border-accent font-semibold text-ink' : 'border-transparent font-medium text-ink-muted hover:text-ink'
                }`}
              >
                <span>
                  {specLanguageLabel(language)}
                  {language === primaryLanguage && <span className="text-danger-text">*</span>}
                </span>
                {empty && <span title={t('emptyLanguage')} aria-label={t('emptyLanguage')} className="inline-block size-1.5 rounded-full border border-ink-faint" />}
              </button>
            );
          })}
        </div>

        {!readOnly && <SpecEditorToolbar editor={editors[active] ?? null} linkShortcut={linkShortcut} refShortcut={refShortcut} language={active} />}

        {languages.map((language) => (
          <LanguageEditor
            key={language}
            language={language}
            text={texts[language] ?? ''}
            readOnly={readOnly}
            hidden={language !== active}
            placeholder={t('placeholder')}
            ariaLabel={`${label ?? t('languagesLabel')} (${specLanguageLabel(language)})`}
            onChange={(markdown) => handleChange(language, markdown)}
            onEditor={handleEditor}
            onLinkShortcut={() => linkShortcut.current?.()}
            onRefTrigger={() => refShortcut.current?.(true)}
          />
        ))}
      </div>

      {namePrefix &&
        !readOnly &&
        languages.map((language) => (
          <input key={language} type="hidden" name={`${namePrefix}_${language}`} value={texts[language] ?? ''} />
        ))}

      {required && !readOnly && primaryLanguage && (
        // A hidden input never takes part in constraint validation, so the "required" carrier is a
        // visually hidden text input. Its bubble is suppressed: the editor shows its own error.
        <input
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
          required
          value={primaryText.trim()}
          onChange={() => {}}
          onInvalid={(e) => {
            e.preventDefault();
            setMissingPrimary(true);
            setActive(primaryLanguage);
            requestAnimationFrame(() => editors[primaryLanguage]?.commands.focus());
          }}
        />
      )}

      {missingPrimary && primaryLanguage && (
        <p role="alert" className="text-sm font-normal text-danger-text">
          {t('primaryRequired', { language: specLanguageLabel(primaryLanguage) })}
        </p>
      )}
    </div>
  );
}
