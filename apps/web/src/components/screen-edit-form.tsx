'use client';

import { useActionState, useState } from 'react';
import { Link } from '@/i18n/navigation';
import { updateScreen, type UpdateScreenState } from '@/lib/actions/screens';

const initialState: UpdateScreenState = { status: 'idle' };

type Labels = {
  screenId: string;
  screenIdHint: string;
  name: string;
  save: string;
  saving: string;
  cancel: string;
  errorRequired: string;
  errorDuplicate: string;
  errorLocked: string;
  errorNotFound: string;
  errorUnexpected: string;
};

/** Mirrors the create form field for field -- the two are the same decision made at different
 * times, and an edit form that looked different would read as a different thing. */
export function ScreenEditForm({
  screenDbId,
  projectId,
  locale,
  current,
  labels,
}: {
  screenDbId: string;
  projectId: string;
  locale: string;
  current: { screenCode: string; name: string };
  labels: Labels;
}) {
  const [state, formAction, pending] = useActionState(
    updateScreen.bind(null, screenDbId, projectId, locale),
    initialState,
  );
  // Controlled, not `defaultValue`: React resets an uncontrolled form after its action runs,
  // so a rejected save (a code someone else already holds, an approved screen) would wipe what
  // the person had just typed and hand them back the old value along with the complaint.
  const [screenCode, setScreenCode] = useState(current.screenCode);
  const [name, setName] = useState(current.name);

  const message =
    state.status === 'error'
      ? {
          required: labels.errorRequired,
          duplicate: labels.errorDuplicate,
          locked: labels.errorLocked,
          'not-found': labels.errorNotFound,
          unexpected: labels.errorUnexpected,
        }[state.code]
      : null;

  return (
    <form action={formAction} className="card flex flex-col gap-4 p-5">
      <label className="field">
        {labels.screenId}
        <input
          name="screenId"
          required
          value={screenCode}
          onChange={(event) => setScreenCode(event.target.value)}
          placeholder={labels.screenIdHint}
          className="input font-mono"
        />
      </label>

      <label className="field">
        {labels.name}
        <input name="name" required value={name} onChange={(event) => setName(event.target.value)} className="input" />
      </label>

      <div className="mt-1 flex gap-2">
        <button type="submit" disabled={pending} className="btn btn-primary">
          {pending ? labels.saving : labels.save}
        </button>
        <Link href={`/projects/${projectId}`} className="btn btn-ghost">
          {labels.cancel}
        </Link>
      </div>

      {message && <p className="text-sm text-danger-text">{message}</p>}
    </form>
  );
}
