'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { locHasText, type LocMap } from '@screen-spec/shared';
import { createSharedSpec } from '@/lib/actions/shared-specs';
import { SharedSpecFormFields, type SharedSpecFormLabels } from '@/components/shared-spec-form-fields';

export type SharedSpecCreateLabels = SharedSpecFormLabels & {
  openButton: string;
  dialogTitle: string;
  submitButton: string;
  submitting: string;
  cancelButton: string;
  incompleteHint: string;
};

const EMPTY_LOGIC: LocMap = {};

/** Authoring a spec dùng chung from the management screen, with no spec item involved
 * (2026-09-03). Until this existed the only way to make one from the UI was to open some node's
 * spec editor and promote its text -- so a PM could not lay down a project's rule library before
 * any screen had been imported, though an agent over MCP always could.
 *
 * Refreshes the route rather than threading the new row into client state: the list is a server
 * component, and `createSharedSpec` already revalidates. */
export function SharedSpecCreate({
  projectId,
  languages,
  primaryLanguage,
  labels,
}: {
  projectId: string;
  languages: string[];
  primaryLanguage: string;
  labels: SharedSpecCreateLabels;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [logic, setLogic] = useState<LocMap>(EMPTY_LOGIC);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setOpen(false);
    setName('');
    setLogic(EMPTY_LOGIC);
    setError(null);
  }

  // Same bar the server core enforces, from the same function -- so the button never promises a
  // save the core will refuse, and never refuses one it would accept. That bar is now the
  // project's primary language alone: translations are filled in later, by someone else.
  const complete = Boolean(name.trim()) && locHasText(logic, primaryLanguage);

  async function handleSubmit() {
    setSubmitting(true);
    setError(null);
    const result = await createSharedSpec(projectId, name.trim(), logic);
    setSubmitting(false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    close();
    router.refresh();
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="btn btn-primary">
        {labels.openButton}
      </button>
    );
  }

  return (
    <>
      <button type="button" disabled className="btn btn-primary">
        {labels.openButton}
      </button>
      <div className="animate-fade-in fixed inset-0 z-[60] flex items-center justify-center bg-scrim p-4" role="dialog" aria-modal="true" onClick={close}>
        <div className="animate-dialog-in w-full max-w-lg rounded-md bg-surface p-4 shadow-pop" onClick={(e) => e.stopPropagation()}>
          <h2 className="mb-3 text-sm font-semibold">{labels.dialogTitle}</h2>

          <SharedSpecFormFields
            name={name}
            logic={logic}
            onNameChange={setName}
            onLogicChange={setLogic}
            languages={languages}
            labels={{ nameLabel: labels.nameLabel, logicLabel: labels.logicLabel }}
          />

          {!complete && <p className="mb-3 text-xs text-ink-muted">{labels.incompleteHint}</p>}
          {error && <p className="mb-3 text-sm text-danger-text">{error}</p>}

          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={close} className="btn btn-sm btn-ghost">
              {labels.cancelButton}
            </button>
            <button type="button" disabled={submitting || !complete} onClick={handleSubmit} className="btn btn-sm btn-primary">
              {submitting ? labels.submitting : labels.submitButton}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
