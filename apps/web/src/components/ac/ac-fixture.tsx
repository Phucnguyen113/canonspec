'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { stripRefMarkdown } from '@screen-spec/shared';
import { saveScreenFixture } from '@/lib/actions/acceptance-criteria';
import { acErrorMessage, acErrorMsgs } from '@/lib/ac/ac-view';
import type { AcLabels } from './ac-types';

export function AcFixture({
  screenId,
  canEdit,
  fixture,
  defaultOpen,
  labels,
}: {
  screenId: string;
  canEdit: boolean;
  fixture: { body: string; updatedAt: string } | null;
  defaultOpen: boolean;
  labels: AcLabels;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [openedStamp, setOpenedStamp] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setPending(true);
    setError(null);
    try {
      const result = await saveScreenFixture(screenId, draft, openedStamp);
      if (result.success) {
        router.refresh();
        setEditing(false);
      } else {
        setError(acErrorMessage(result.error, acErrorMsgs(labels)));
      }
    } catch {
      setError(labels.errGeneric);
    } finally {
      setPending(false);
    }
  }

  return (
    <details open={defaultOpen || editing} className="card px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">{labels.fixtureTitle}</summary>
      <div className="mt-2 text-sm">
        {editing ? (
          <div className="flex flex-col gap-2">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              rows={6}
              aria-label={labels.fixtureTitle}
              placeholder={labels.fixturePlaceholder}
              className="input font-mono text-xs"
            />
            {error && (
              <p role="alert" className="text-sm text-danger-text">
                {error}
              </p>
            )}
            <div className="flex gap-2">
              <button type="button" className="btn btn-sm btn-primary" onClick={save} disabled={pending}>
                {pending ? labels.saving : labels.fixtureSave}
              </button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => setEditing(false)} disabled={pending}>
                {labels.fixtureCancel}
              </button>
            </div>
          </div>
        ) : (
          <>
            {fixture && fixture.body.trim() ? (
              <p className="whitespace-pre-wrap break-words">{stripRefMarkdown(fixture.body)}</p>
            ) : (
              <p className="text-ink-muted">{labels.fixtureEmpty}</p>
            )}
            {canEdit && (
              <button
                type="button"
                className="btn btn-sm btn-outline mt-2"
                onClick={() => {
                  setDraft(fixture?.body ?? '');
                  setOpenedStamp(fixture?.updatedAt ?? null);
                  setError(null);
                  setEditing(true);
                }}
              >
                {labels.fixtureEdit}
              </button>
            )}
          </>
        )}
      </div>
    </details>
  );
}
