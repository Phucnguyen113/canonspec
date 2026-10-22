'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatRefTargetLabel, formatSpecRefMarkdown, locTextOrAny, type SpecRefTarget } from '@screen-spec/shared';
import { createAcceptanceCriterion, updateAcceptanceCriterion } from '@/lib/actions/acceptance-criteria';
import { AC_CONFLICT } from '@/lib/ac/ac-errors';
import { acErrorMessage, acErrorMsgs, expectedStamp, insertRefAt, targetOptions, type AcNodeOption } from '@/lib/ac/ac-view';
import { useSpecRefs } from '@/components/spec-ref-context';
import { SpecRefPicker } from '@/components/spec-ref-picker';
import type { AcLabels, AcRowData } from './ac-types';

type Field = 'given' | 'when' | 'then';
type PickerState = { mode: 'field'; field: Field; caret: number } | null;
export type AcTargetChoice = { id: string; label: string };

export function AcEditForm({
  screenId,
  row,
  defaults,
  sections,
  nodes,
  lang,
  labels,
  onClose,
  deleted = false,
}: {
  screenId: string;
  /** null = new AC. */
  row: AcRowData | null;
  /** New AC only: preselected section and rule targets. */
  defaults?: { sectionId: string | null; targets: AcTargetChoice[] };
  sections: { id: string; label: string }[];
  /** This screen's nodes, the only valid targets. */
  nodes: AcNodeOption[];
  lang: string;
  labels: AcLabels;
  onClose: () => void;
  /** The row was deleted elsewhere while this form was open: the form stays so the text can be copied. */
  deleted?: boolean;
}) {
  const router = useRouter();
  const refs = useSpecRefs();
  const [text, setText] = useState<Record<Field, string>>({ given: row?.given ?? '', when: row?.when ?? '', then: row?.then ?? '' });
  const [verify, setVerify] = useState<'auto' | 'manual'>(row?.verify === 'auto' ? 'auto' : 'manual');
  const [sectionId, setSectionId] = useState<string | null>(row ? row.sectionId : (defaults?.sectionId ?? null));
  const [targets, setTargets] = useState<AcTargetChoice[]>(
    row ? row.targets.map((t) => ({ id: t.id, label: `${locTextOrAny(t.name, lang)} ${t.code}`.trim() })) : (defaults?.targets ?? []),
  );
  const [picker, setPicker] = useState<PickerState>(null);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);
  const [targetQuery, setTargetQuery] = useState('');
  // The stamp this form's text was read at; a later refresh must not move it (lost-update guard).
  const [openedStamp] = useState(row?.updatedAt);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const areas = useRef<Record<Field, HTMLTextAreaElement | null>>({ given: null, when: null, then: null });

  const errorMsgs = acErrorMsgs(labels);

  function addTarget(option: { id: string; label: string }) {
    setTargets((prev) => (prev.some((p) => p.id === option.id) ? prev : [...prev, { id: option.id, label: option.label }]));
    setTargetPickerOpen(false);
    setTargetQuery('');
  }

  function pickIntoField(field: Field, caret: number, target: SpecRefTarget) {
    refs?.register(target);
    // Labelled here, not left to the save-time relabel: register() is async.
    const label = refs ? formatRefTargetLabel(target, refs.language, refs.languages) : target.label;
    const next = insertRefAt(text[field], caret, formatSpecRefMarkdown(target.kind, target.id, label));
    setText((prev) => ({ ...prev, [field]: next.text }));
    setPicker(null);
    requestAnimationFrame(() => {
      const el = areas.current[field];
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    });
  }

  async function save() {
    if (!text.given.trim() || !text.when.trim() || !text.then.trim()) {
      setError(labels.errEmpty);
      return;
    }
    setPending(true);
    setError(null);
    setConflict(false);
    try {
      const body = { ...text, verify, sectionId, targetIds: targets.map((t) => t.id) };
      const result = row ? await updateAcceptanceCriterion(row.id, body, expectedStamp(openedStamp, row.updatedAt)) : await createAcceptanceCriterion(screenId, body);
      if (result.success) {
        router.refresh();
        onClose();
        return;
      }
      setConflict(result.error === AC_CONFLICT);
      setError(acErrorMessage(result.error, errorMsgs));
    } catch {
      setError(labels.errGeneric);
    } finally {
      setPending(false);
    }
  }

  const fields: [Field, string][] = [
    ['given', labels.given],
    ['when', labels.when],
    ['then', labels.then],
  ];

  return (
    <div className="flex flex-col gap-3 px-3 py-3">
      <div className="text-sm font-medium">{row ? row.code : labels.newAcTitle}</div>
      {deleted && (
        <p role="alert" className="rounded-md border border-line-strong bg-danger-soft px-3 py-2 text-sm text-danger-text">
          {labels.deletedWhileEditing}
        </p>
      )}

      {fields.map(([field, label]) => (
        <div key={field} className="field">
          <label htmlFor={`ac-${row?.id ?? 'new'}-${field}`} className="text-xs text-ink-muted">
            {label}
          </label>
          <div className="flex items-start gap-2">
            <textarea
              id={`ac-${row?.id ?? 'new'}-${field}`}
              ref={(el) => {
                areas.current[field] = el;
              }}
              value={text[field]}
              rows={2}
              onChange={(e) => setText((prev) => ({ ...prev, [field]: e.target.value }))}
              className="input flex-1 text-sm"
            />
            <button
              type="button"
              className="btn btn-sm btn-outline"
              aria-label={labels.insertRef}
              aria-expanded={picker?.mode === 'field' && picker.field === field}
              title={labels.insertRef}
              onClick={() => setPicker({ mode: 'field', field, caret: areas.current[field]?.selectionStart ?? text[field].length })}
            >
              @
            </button>
          </div>
          {picker?.mode === 'field' && picker.field === field && (
            <SpecRefPicker onCancel={() => setPicker(null)} onPick={(t) => pickIntoField(field, picker.caret, t)} />
          )}
        </div>
      ))}

      <div className="flex flex-col gap-1">
        <span className="text-xs text-ink-muted">{labels.targetsLabel}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {targets.map((t) => (
            <span key={t.id} className="tag tag-neutral inline-flex items-center gap-1">
              {t.label}
              <button
                type="button"
                aria-label={`${labels.removeTarget} ${t.label}`}
                className="text-ink-faint hover:text-ink"
                onClick={() => setTargets((prev) => prev.filter((p) => p.id !== t.id))}
              >
                ×
              </button>
            </span>
          ))}
          <button type="button" className="btn btn-sm btn-outline" aria-expanded={targetPickerOpen} onClick={() => setTargetPickerOpen((o) => !o)}>
            {labels.addTarget}
          </button>
        </div>
        {targetPickerOpen && (
          <div className="flex flex-col gap-1 border-t border-line px-2 py-1.5">
            <input
              autoFocus
              value={targetQuery}
              onChange={(e) => setTargetQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setTargetPickerOpen(false);
                }
              }}
              placeholder={labels.targetSearch}
              aria-label={labels.targetSearch}
              className="input h-8 text-sm"
            />
            <ul className="max-h-56 overflow-y-auto rounded-md border border-line bg-surface">
              {targetOptions(nodes, targetQuery).map((o) => (
                <li key={o.id}>
                  <button type="button" onClick={() => addTarget(o)} className="flex w-full items-baseline gap-2 px-2 py-1.5 text-left text-sm hover:bg-accent-soft">
                    <span className="truncate">{o.name || o.code}</span>
                    <span className="ml-auto shrink-0 font-mono text-xs text-ink-faint">{o.code}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <label className="field text-xs text-ink-muted">
          {labels.sectionLabel}
          <select className="input h-8 text-sm" value={sectionId ?? ''} onChange={(e) => setSectionId(e.target.value || null)}>
            <option value="">{labels.noSection}</option>
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="flex items-center gap-3 text-sm">
          <legend className="sr-only">{labels.verifyLabel}</legend>
          {(['manual', 'auto'] as const).map((v) => (
            <label key={v} className="inline-flex items-center gap-1">
              <input type="radio" name={`ac-verify-${row?.id ?? 'new'}`} checked={verify === v} onChange={() => setVerify(v)} />
              {v === 'auto' ? labels.verifyAuto : labels.verifyManual}
            </label>
          ))}
        </fieldset>
      </div>

      {error && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-text">
          {error}
          {conflict && (
            <button
              type="button"
              className="btn btn-sm btn-outline"
              onClick={() => {
                router.refresh();
                onClose();
              }}
            >
              {labels.reload}
            </button>
          )}
        </p>
      )}

      <div className="flex gap-2">
        <button type="button" className="btn btn-sm btn-primary" onClick={save} disabled={pending}>
          {pending ? labels.saving : labels.save}
        </button>
        <button type="button" className="btn btn-sm btn-outline" onClick={onClose} disabled={pending}>
          {labels.cancel}
        </button>
      </div>
    </div>
  );
}
