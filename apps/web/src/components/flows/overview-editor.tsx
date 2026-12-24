'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from '@/i18n/navigation';
import { specLanguageLabel, type LocMap } from '@canonspec/shared';
import { SpecMarkdownField } from '@/components/spec-markdown-field';
import { SourcePlaces } from '@/components/source-places';
import type { SourceFilePlaces } from '@/lib/reading/element-places';
import { useToast } from '@/components/ui/toast';
import { createActor, deleteActor, ensureOverview, moveActor, updateActor, updateOverview } from '@/lib/actions/project-overview';
import type { ActorDTO, OverviewDTO } from '@/lib/flow-dto';
import { parseActorInUse } from '@/lib/flows/actor-in-use';
import { formatMessage } from '@/lib/format-message';

type Result = { success: true; data: OverviewDTO } | { success: false; error: string };

export function OverviewEditor({
  projectId,
  languages,
  primaryLanguage,
  initial,
  canEdit,
  labels,
  sources = {},
}: {
  projectId: string;
  languages: string[];
  primaryLanguage: string;
  initial: OverviewDTO | null;
  canEdit: boolean;
  labels: Record<string, string>;
  /** Actor id -> the source lines it comes from (an imported project only). */
  sources?: Record<string, SourceFilePlaces[]>;
}) {
  const toast = useToast();
  const tc = useTranslations('Common');
  const router = useRouter();
  const [overview, setOverview] = useState(initial);
  const [body, setBody] = useState<LocMap>(initial?.body ?? {});
  const [newActor, setNewActor] = useState('');
  const [busy, setBusy] = useState(false);
  const [describing, setDescribing] = useState<string | null>(null);

  // resetBody: only the body save and the create path replace the body draft; actor actions must not clobber unsaved edits.
  async function run(fn: () => Promise<Result>, resetBody = false): Promise<boolean> {
    setBusy(true);
    let r: Result;
    try {
      r = await fn();
    } catch {
      // A thrown server action (network drop, server crash) must not leave the editor stuck busy.
      toast(tc('errorGeneric'), { tone: 'error' });
      return false;
    } finally {
      setBusy(false);
    }
    if (!r.success) {
      const inUse = parseActorInUse(r.error);
      toast(inUse === null ? r.error : formatMessage(labels.actorInUse, { count: inUse }), { tone: 'error' });
      return false;
    }
    setOverview(r.data);
    if (resetBody) setBody(r.data.body);
    // The review panel's verdict is computed server-side; refresh so it follows the edit.
    router.refresh();
    return true;
  }

  if (!overview) {
    return (
      <div className="empty-state">
        <p>{labels.overviewEmpty}</p>
        {canEdit && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const created = await ensureOverview(projectId);
                if (!created.success) return created;
                return updateOverview(projectId, { [primaryLanguage]: labels.overviewTemplate });
              }, true)
            }
          >
            {labels.overviewCreate}
          </button>
        )}
      </div>
    );
  }

  // Status from the latest server prop (refreshed after a review transition), not the local
  // copy taken at mount -- so an approve locks the editor without a reload.
  const status = initial?.status ?? overview.status;
  const editable = canEdit && status !== 'approved';
  return (
    <div className="flex flex-col gap-6">
      {!editable && canEdit && <p className="text-sm text-warning-text">{labels.lockedHint}</p>}
      <div className="flex flex-col gap-2">
        <SpecMarkdownField label={labels.overviewBody} languages={languages} primaryLanguage={primaryLanguage} value={body} onChange={setBody} readOnly={!editable} />
        {editable && (
          <div>
            <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => run(() => updateOverview(projectId, body), true)}>
              {labels.save}
            </button>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <div className="mb-3 flex flex-col gap-1">
          <h3 className="section-head mb-0">{labels.actors}</h3>
          <p className="text-sm text-ink-muted">{labels.actorsCaption}</p>
        </div>
        <ul className="list">
          {overview.actors.map((a, i) => (
            <li key={a.id} className="list-row flex flex-col items-stretch gap-3 p-4">
              <div className="flex flex-wrap items-start gap-2">
                <ActorNameFields
                  actor={a}
                  languages={languages}
                  primaryLanguage={primaryLanguage}
                  editable={editable}
                  busy={busy}
                  label={labels.actorName}
                  onSave={(name) => run(() => updateActor(projectId, a.id, { name }))}
                />
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => setDescribing(describing === a.id ? null : a.id)}>
                  {labels.actorDescription}
                </button>
                {editable && (
                  <>
                    <button type="button" className="btn btn-sm btn-ghost" disabled={busy || i === 0} onClick={() => run(() => moveActor(projectId, a.id, 'up'))}>
                      {labels.moveUp}
                    </button>
                    <button type="button" className="btn btn-sm btn-ghost" disabled={busy || i === overview.actors.length - 1} onClick={() => run(() => moveActor(projectId, a.id, 'down'))}>
                      {labels.moveDown}
                    </button>
                    <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => run(() => deleteActor(projectId, a.id))}>
                      {labels.actorDelete}
                    </button>
                  </>
                )}
              </div>
              <SourcePlaces files={sources[a.id]} />
              {describing === a.id && (
                <ActorDescription
                  key={a.id}
                  initial={a.description}
                  languages={languages}
                  primaryLanguage={primaryLanguage}
                  editable={editable}
                  busy={busy}
                  label={labels.actorDescription}
                  saveLabel={labels.save}
                  onSave={(description) => run(() => updateActor(projectId, a.id, { description }))}
                />
              )}
            </li>
          ))}
        </ul>
        {editable && (
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!newActor.trim()) return;
              run(() => createActor(projectId, { [primaryLanguage]: newActor.trim() })).then((ok) => {
                if (ok) setNewActor('');
              });
            }}
          >
            <input className="input input-sm min-w-0 flex-1 sm:max-w-sm" placeholder={labels.actorName} value={newActor} onChange={(e) => setNewActor(e.target.value)} />
            <button type="submit" className="btn btn-sm btn-outline" disabled={busy}>
              {labels.actorAdd}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

/** One controlled input per project language, like the flow name. Each blur that changed a
 * language saves the whole draft (the server merges it into the stored LocMap); a failed save
 * keeps the draft on screen, so the next blur retries rather than silently showing unsaved text. */
function ActorNameFields({
  actor,
  languages,
  primaryLanguage,
  editable,
  busy,
  label,
  onSave,
}: {
  actor: ActorDTO;
  languages: string[];
  primaryLanguage: string;
  editable: boolean;
  busy: boolean;
  label: string;
  onSave: (name: LocMap) => void;
}) {
  const [draft, setDraft] = useState<LocMap>(actor.name);
  return (
    <div className="grid min-w-0 flex-1 basis-full gap-2 sm:basis-0 sm:grid-cols-2">
      {languages.map((language) => {
        const fieldLabel = `${label} (${specLanguageLabel(language)})`;
        return (
          <input
            key={language}
            className="input input-sm"
            aria-label={fieldLabel}
            placeholder={fieldLabel}
            value={draft[language] ?? ''}
            readOnly={!editable}
            required={language === primaryLanguage}
            onChange={(e) => setDraft({ ...draft, [language]: e.target.value })}
            onBlur={() => {
              if (editable && !busy && (draft[language] ?? '') !== (actor.name[language] ?? '')) onSave(draft);
            }}
          />
        );
      })}
    </div>
  );
}

function ActorDescription({
  initial,
  languages,
  primaryLanguage,
  editable,
  busy,
  label,
  saveLabel,
  onSave,
}: {
  initial: LocMap;
  languages: string[];
  primaryLanguage: string;
  editable: boolean;
  busy: boolean;
  label: string;
  saveLabel: string;
  onSave: (description: LocMap) => void;
}) {
  const [value, setValue] = useState<LocMap>(initial);
  return (
    <div className="flex flex-col gap-2">
      <SpecMarkdownField label={label} languages={languages} primaryLanguage={primaryLanguage} value={value} onChange={setValue} readOnly={!editable} />
      {editable && (
        <div>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => onSave(value)}>
            {saveLabel}
          </button>
        </div>
      )}
    </div>
  );
}
