import { resolveForAuthoring, stripMarkdown, type LocMap } from '@screen-spec/shared';
import { Link } from '@/i18n/navigation';
import { SpecMarkdownField } from '@/components/spec-markdown-field';
import { formatMessage } from '@/lib/format-message';
import { specMarkdownToText } from '@/lib/export/render-flow-html';
import type { ActorDTO } from '@/lib/flow-dto';
import type { FlowStepView } from '@/lib/flows/load-flow';

export interface FlowTimelineLabels {
  stepN: string;
  external: string;
  broken: string;
  untranslated: string;
}

/** A flow told as a reading: one card per step, in order. Screen steps link to the screen view
 * with `?flow=&step=`, so the screen page can show where in this flow the reader is (and which
 * occurrence, when a screen appears twice). Read-only; the editor is `flow-editor.tsx`. Notes
 * render through SpecMarkdownField, so the page must wrap this in a SpecRefProvider. */
export function FlowTimeline({
  projectId,
  flowId,
  steps,
  actorsById,
  language,
  primaryLanguage,
  languages,
  labels,
}: {
  projectId: string;
  flowId: string;
  steps: FlowStepView[];
  actorsById: Map<string, ActorDTO>;
  language: string;
  primaryLanguage: string;
  languages: string[];
  labels: FlowTimelineLabels;
}) {
  const text = (loc: LocMap | null) => {
    const r = resolveForAuthoring(loc ?? {}, language, primaryLanguage);
    return r.kind === 'empty' ? '' : stripMarkdown(r.text);
  };
  // An off-screen step's title is spec Markdown with @ refs: show it as plain prose -- markup
  // dropped, each ref by its label -- never the raw `[@…](spec:…)` source.
  const titleText = (loc: LocMap | null) => {
    const r = resolveForAuthoring(loc ?? {}, language, primaryLanguage);
    return r.kind === 'empty' ? '' : specMarkdownToText(r.text, (_kind, _id, label) => label);
  };

  return (
    <ol className="flex flex-col gap-4">
      {steps.map((step, i) => {
        const stepActors = step.actorIds.flatMap((id) => actorsById.get(id) ?? []);
        const note = resolveForAuthoring(step.note, language, primaryLanguage);
        return (
          <li key={step.id} className="card flex flex-col gap-4 p-4 sm:flex-row">
            <div className="flex shrink-0 flex-row flex-wrap items-center gap-2 sm:w-32 sm:flex-col sm:items-start">
              <span className="text-sm font-semibold">{formatMessage(labels.stepN, { n: i + 1 })}</span>
              {stepActors.map((actor) => (
                <span key={actor.id} className="tag tag-accent">
                  {text(actor.name)}
                </span>
              ))}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-3">
              {step.kind === 'screen' && step.screen && (
                <Link
                  href={`/projects/${projectId}/screens/${step.screen.id}/view?flow=${encodeURIComponent(flowId)}&step=${encodeURIComponent(step.id)}`}
                  className="group flex items-start gap-3"
                >
                  {step.thumbnail ? (
                    // eslint-disable-next-line @next/next/no-img-element -- API-served design image, same as the screen list
                    <img src={step.thumbnail} alt="" loading="lazy" className="h-20 w-32 shrink-0 rounded-md border border-line bg-surface-2 object-cover object-top" />
                  ) : (
                    <span className="h-20 w-32 shrink-0 rounded-md border border-dashed border-line bg-surface-2" />
                  )}
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-mono text-xs text-ink-muted">{step.screen.screenId}</span>
                    <span className="link font-medium">{step.screen.name}</span>
                    {step.designName && <span className="text-xs text-ink-muted">{step.designName}</span>}
                  </span>
                </Link>
              )}
              {step.kind === 'external' && (
                <div className="rounded-md border border-dashed border-line p-3">
                  <span className="tag tag-neutral">{labels.external}</span>
                  <p className="mt-1 font-medium">{titleText(step.title)}</p>
                </div>
              )}
              {step.kind === 'broken' && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="tag tag-danger">{labels.broken}</span>
                  {step.targetLabel && <span className="text-sm text-ink-muted">{step.targetLabel}</span>}
                </div>
              )}
              {note.kind !== 'empty' && (
                <div className="flex flex-col gap-1">
                  {note.kind === 'fallback' && <span className="tag tag-warning self-start">{labels.untranslated}</span>}
                  <SpecMarkdownField
                    readOnly
                    languages={languages}
                    primaryLanguage={primaryLanguage}
                    initialLanguage={note.kind === 'fallback' ? primaryLanguage : language}
                    value={step.note}
                  />
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
