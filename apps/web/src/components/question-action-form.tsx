'use client';

// A plain form around one Q&A server action: shows the action's message under the button and
// resets on success. The fields are the page's own (server-rendered) children.
import { useActionState, useEffect, useRef, type ReactNode } from 'react';
import type { QuestionFormState } from '@/lib/actions/questions';

type Props = {
  action: (prev: QuestionFormState, form: FormData) => Promise<QuestionFormState>;
  submitLabel: string;
  /** Turns the action's ok message into the sentence shown; the default shows it as is. */
  okText?: Record<string, string>;
  children?: ReactNode;
  className?: string;
  buttonClassName?: string;
  /** Wording for the import result (JSON from the action). */
  importTemplate?: string;
};

function fill(template: string, values: Record<string, string | number>) {
  return Object.entries(values).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, String(v)), template);
}

export function QuestionActionForm({ action, submitLabel, okText, children, className, buttonClassName, importTemplate }: Props) {
  const [state, run, pending] = useActionState(action, { status: 'idle' });
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.status === 'ok') ref.current?.reset();
  }, [state]);

  let message: string | null = null;
  if (state.status === 'error') message = state.message;
  if (state.status === 'ok') {
    if (importTemplate) {
      const r = JSON.parse(state.message) as { updated: string[]; unchanged: string[]; unknown: string[]; reopened?: string[] };
      const reopened = r.reopened ?? [];
      message =
        fill(importTemplate, { updated: r.updated.length, unchanged: r.unchanged.length, unknown: r.unknown.length, reopened: reopened.length }) +
        (r.updated.length ? ` (${r.updated.join(', ')})` : '') +
        (reopened.length ? ` ⟲ ${reopened.join(', ')}` : '');
    } else {
      message = okText?.template ? fill(okText.template, { code: state.message }) : state.message;
    }
  }

  return (
    <form ref={ref} action={run} className={className ?? 'flex flex-col gap-2'}>
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={buttonClassName ?? 'btn btn-primary btn-sm'} disabled={pending}>
          {submitLabel}
        </button>
        {message && (
          <span role="status" className={`text-sm ${state.status === 'error' ? 'text-danger-text' : 'text-ink-muted'}`}>
            {message}
          </span>
        )}
      </div>
    </form>
  );
}
