'use client';

import { useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Link, useRouter } from '@/i18n/navigation';
import { specLanguageLabel, type LocMap } from '@screen-spec/shared';
import { SpecMarkdownField } from '@/components/spec-markdown-field';
import { Popover } from '@/components/ui/popover';
import { StatusBadge } from '@/components/ui/status-badge';
import { useToast } from '@/components/ui/toast';
import { StepTargetPicker, type StepTargetPickerLabels } from '@/components/flows/step-target-picker';
import { addFlowStep, deleteFlowStep, moveFlowStep, updateFlow, updateFlowStep } from '@/lib/actions/flows';
import type { ActorDTO, FlowDTO } from '@/lib/flow-dto';
import type { FlowPageData, FlowStepView } from '@/lib/flows/load-flow';
import type { StepTargetInput } from '@/lib/spec-write/flows-core';
import { formatMessage } from '@/lib/format-message';

type Result = { success: true; data: FlowDTO } | { success: false; error: string };
type Run = (fn: () => Promise<Result>) => Promise<boolean>;

function actorName(actor: ActorDTO, primaryLanguage: string): string {
  return actor.name[primaryLanguage]?.trim() || Object.values(actor.name).find((v) => v?.trim()) || actor.id;
}

/**
 * The flow authoring surface: header (name, purpose) and the ordered steps. Steps render from
 * the server prop (`data`) and every successful action refreshes it, so kind/thumbnail/order
 * always come from the server; only unsaved drafts live in local state, keyed per step so a
 * reorder or a refresh never drops them.
 */
export function FlowEditor({
  projectId,
  data,
  canEdit,
  labels,
}: {
  projectId: string;
  data: FlowPageData;
  canEdit: boolean;
  labels: Record<string, string>;
}) {
  const toast = useToast();
  const tc = useTranslations('Common');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [refreshing, startRefresh] = useTransition();
  const { flow, project, actors } = data;
  const [name, setName] = useState<LocMap>(flow.name);
  const [purpose, setPurpose] = useState<LocMap>(flow.purpose);
  const [addingExternal, setAddingExternal] = useState(false);
  const [externalTitle, setExternalTitle] = useState('');

  // From the latest server prop: a review transition refreshes it, so approve locks the editor live.
  const locked = flow.status === 'approved';
  const editable = canEdit && !locked;
  const disabled = busy || refreshing;

  const pickerLabels: StepTargetPickerLabels = {
    searchScreen: labels.searchScreen,
    pickDesign: labels.pickDesign,
    anyDesign: labels.anyDesign,
    noScreens: labels.noScreens,
    loading: labels.loading,
    cancel: labels.cancel,
    confirm: labels.pickScreen,
  };

  const run: Run = async (fn) => {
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
      toast(r.error, { tone: 'error' });
      return false;
    }
    // The action returns a bare FlowDTO; refresh for the decorated steps and the review verdict.
    startRefresh(() => router.refresh());
    return true;
  };

  async function addExternal() {
    const title = externalTitle.trim();
    if (!title) return;
    const ok = await run(() => addFlowStep(flow.id, { kind: 'external', title: { [project.primaryLanguage]: title } }));
    if (ok) {
      setExternalTitle('');
      setAddingExternal(false);
    }
  }

  return (
    <div className="flex flex-col gap-8">
      {locked && <p className="text-sm text-warning-text">{labels.lockedHint}</p>}

      <section className="flex flex-col gap-3">
        <div className="grid gap-3">
          {project.languages.map((language) => (
            <label className="field" key={language}>
              {`${labels.name} (${specLanguageLabel(language)})`}
              <input
                className="input"
                value={name[language] ?? ''}
                readOnly={!editable}
                required={language === project.primaryLanguage}
                onChange={(e) => setName({ ...name, [language]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <SpecMarkdownField label={labels.purpose} languages={project.languages} primaryLanguage={project.primaryLanguage} value={purpose} onChange={setPurpose} readOnly={!editable} />
        {editable && (
          <div>
            <button type="button" className="btn btn-sm btn-primary" disabled={disabled} onClick={() => run(() => updateFlow(flow.id, { name, purpose }))}>
              {labels.saveHeader}
            </button>
          </div>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="section-head">{labels.steps}</h2>
        {flow.steps.length === 0 ? (
          <p className="empty-state">{labels.emptySteps}</p>
        ) : (
          <ol className="flex flex-col gap-4">
            {flow.steps.map((step, i) => (
              <StepCard
                key={step.id}
                projectId={projectId}
                flowId={flow.id}
                step={step}
                index={i}
                count={flow.steps.length}
                languages={project.languages}
                primaryLanguage={project.primaryLanguage}
                actors={actors}
                editable={editable}
                disabled={disabled}
                labels={labels}
                pickerLabels={pickerLabels}
                run={run}
              />
            ))}
          </ol>
        )}

        {editable && (
          <div className="flex flex-wrap items-start gap-2">
            {addingExternal ? (
              <form
                className="card flex w-full flex-col gap-2 p-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  void addExternal();
                }}
              >
                <span className="text-sm font-medium">{labels.addStepExternal}</span>
                <div className="flex flex-wrap gap-2">
                  <input
                    className="input input-sm min-w-0 flex-1 basis-64"
                    placeholder={labels.externalTitle}
                    aria-label={labels.externalTitle}
                    value={externalTitle}
                    autoFocus
                    onChange={(e) => setExternalTitle(e.target.value)}
                  />
                  <button type="submit" className="btn btn-sm btn-primary" disabled={disabled || !externalTitle.trim()}>
                    {labels.add}
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setAddingExternal(false)}>
                    {labels.cancel}
                  </button>
                </div>
              </form>
            ) : (
              <Popover
                align="start"
                panelClassName="w-80 max-w-[calc(100vw-2rem)]"
                trigger={(props) => (
                  <button type="button" className="btn btn-sm btn-outline" disabled={disabled} {...props}>
                    {labels.addStep}
                  </button>
                )}
              >
                {(close) => (
                  <AddStepChooser
                    projectId={projectId}
                    labels={labels}
                    pickerLabels={pickerLabels}
                    onCancel={close}
                    onPickScreen={(target) => {
                      close();
                      void run(() => addFlowStep(flow.id, target));
                    }}
                    onPickExternal={() => {
                      close();
                      setAddingExternal(true);
                    }}
                  />
                )}
              </Popover>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

/** The "+ Add step" panel: first the two kinds of step, each with a one-line explanation (the
 * words "screen step / off-screen step" alone did not tell authors which is which), then the
 * screen picker for a screen step. Mounts fresh on every open, so it always starts at the choice. */
function AddStepChooser({
  projectId,
  labels,
  pickerLabels,
  onCancel,
  onPickScreen,
  onPickExternal,
}: {
  projectId: string;
  labels: Record<string, string>;
  pickerLabels: StepTargetPickerLabels;
  onCancel: () => void;
  onPickScreen: (target: StepTargetInput) => void;
  onPickExternal: () => void;
}) {
  const [pickingScreen, setPickingScreen] = useState(false);
  if (pickingScreen) return <StepTargetPicker projectId={projectId} labels={pickerLabels} onCancel={onCancel} onPick={onPickScreen} />;
  const option = (title: string, hint: string, onClick: () => void) => (
    <button type="button" className="flex w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left hover:bg-surface-2 focus-visible:bg-surface-2" onClick={onClick}>
      <span className="text-sm font-medium text-ink">{title}</span>
      <span className="text-xs text-ink-muted">{hint}</span>
    </button>
  );
  return (
    <div className="flex flex-col gap-0.5 p-1">
      {option(labels.addStepScreen, labels.addStepScreenHint, () => setPickingScreen(true))}
      {option(labels.addStepExternal, labels.addStepExternalHint, onPickExternal)}
    </div>
  );
}

/** A step's users as toggle chips: any number, none allowed. Read-only, only the chosen ones show. */
function ActorChips({
  groupId,
  actors,
  selected,
  onChange,
  editable,
  primaryLanguage,
  labels,
}: {
  groupId: string;
  actors: ActorDTO[];
  selected: string[];
  onChange: (next: string[]) => void;
  editable: boolean;
  primaryLanguage: string;
  labels: Record<string, string>;
}) {
  const shown = editable ? actors : actors.filter((a) => selected.includes(a.id));
  const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  return (
    <div className="field" role="group" aria-labelledby={groupId}>
      <span id={groupId}>{labels.actor}</span>
      <span className="text-xs font-normal text-ink-muted">{labels.actorCaption}</span>
      {shown.length === 0 ? (
        <span className="text-sm font-normal text-ink-faint">{labels.noActor}</span>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {shown.map((a) => {
            const on = selected.includes(a.id);
            return (
              <button
                key={a.id}
                type="button"
                aria-pressed={on}
                disabled={!editable}
                onClick={() => toggle(a.id)}
                className={`rounded-md border px-2.5 py-1 text-sm font-normal transition-colors disabled:cursor-default ${
                  on ? 'border-accent bg-accent-soft text-accent-text' : 'border-line text-ink-muted hover:bg-surface-2 hover:text-ink'
                }`}
              >
                {on && <span aria-hidden="true">✓ </span>}
                {actorName(a, primaryLanguage)}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function StepCard({
  projectId,
  flowId,
  step,
  index,
  count,
  languages,
  primaryLanguage,
  actors,
  editable,
  disabled,
  labels,
  pickerLabels,
  run,
}: {
  projectId: string;
  flowId: string;
  step: FlowStepView;
  index: number;
  count: number;
  languages: string[];
  primaryLanguage: string;
  actors: ActorDTO[];
  editable: boolean;
  disabled: boolean;
  labels: Record<string, string>;
  pickerLabels: StepTargetPickerLabels;
  run: Run;
}) {
  const [note, setNote] = useState<LocMap>(step.note);
  const [title, setTitle] = useState<LocMap>(step.title ?? {});
  const [actorIds, setActorIds] = useState<string[]>(step.actorIds);
  const external = step.kind === 'external';
  const n = index + 1;

  function save() {
    void run(() =>
      updateFlowStep(flowId, step.id, {
        note,
        actorIds,
        ...(external ? { target: { kind: 'external', title } satisfies StepTargetInput } : {}),
      }),
    );
  }

  function remove() {
    if (!window.confirm(formatMessage(labels.deleteStepConfirm, { n }))) return;
    void run(() => deleteFlowStep(flowId, step.id));
  }

  return (
    <li className="card flex flex-col gap-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{formatMessage(labels.stepN, { n })}</span>
        {step.kind === 'screen' && step.screen && (
          <>
            <Link className="tag tag-neutral" href={`/projects/${projectId}/screens/${step.screen.id}/view`}>
              <span className="font-mono">{step.screen.screenId}</span>&nbsp;{step.screen.name}
            </Link>
            {step.designName && <span className="text-sm text-ink-muted">{step.designName}</span>}
            <StatusBadge status={step.screen.status} />
          </>
        )}
        {step.kind === 'external' && <span className="tag tag-accent">{labels.external}</span>}
        {step.kind === 'broken' && (
          <>
            <span className="tag tag-danger">{labels.broken}</span>
            {step.targetLabel && <span className="text-sm text-ink-muted line-through">{step.targetLabel}</span>}
          </>
        )}
      </div>

      <div className="flex flex-col gap-4 sm:flex-row">
        {step.thumbnail && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={step.thumbnail} alt="" loading="lazy" className="h-40 w-full shrink-0 rounded border border-line object-cover object-top sm:w-32" />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          {external && (
            <SpecMarkdownField label={labels.externalTitle} languages={languages} primaryLanguage={primaryLanguage} value={title} onChange={setTitle} readOnly={!editable} />
          )}
          <ActorChips
            groupId={`step-${step.id}-actors`}
            actors={actors}
            // Read-only (e.g. just approved) shows the saved set, never unsaved toggles.
            selected={editable ? actorIds : step.actorIds}
            onChange={setActorIds}
            editable={editable}
            primaryLanguage={primaryLanguage}
            labels={labels}
          />
          <SpecMarkdownField label={labels.note} languages={languages} primaryLanguage={primaryLanguage} value={note} onChange={setNote} readOnly={!editable} />
        </div>
      </div>

      {editable && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <button type="button" className="btn btn-sm btn-primary" disabled={disabled} onClick={save}>
            {labels.saveStep}
          </button>
          <button type="button" className="btn btn-sm btn-ghost" disabled={disabled || index === 0} aria-label={labels.moveUp} title={labels.moveUp} onClick={() => run(() => moveFlowStep(flowId, step.id, 'up'))}>
            ↑
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={disabled || index === count - 1}
            aria-label={labels.moveDown}
            title={labels.moveDown}
            onClick={() => run(() => moveFlowStep(flowId, step.id, 'down'))}
          >
            ↓
          </button>
          {!external && (
            <Popover
              align="start"
              panelClassName="w-80"
              trigger={(props) => (
                <button type="button" className="btn btn-sm btn-ghost" disabled={disabled} {...props}>
                  {labels.retarget}
                </button>
              )}
            >
              {(close) => (
                <StepTargetPicker
                  projectId={projectId}
                  labels={pickerLabels}
                  onCancel={close}
                  onPick={(target) => {
                    close();
                    void run(() => updateFlowStep(flowId, step.id, { target }));
                  }}
                />
              )}
            </Popover>
          )}
          <button type="button" className="btn btn-sm btn-danger ml-auto" disabled={disabled} onClick={remove}>
            {labels.deleteStep}
          </button>
        </div>
      )}
    </li>
  );
}
