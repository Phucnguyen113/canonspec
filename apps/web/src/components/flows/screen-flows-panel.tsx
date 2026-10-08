import { resolveForAuthoring, stripMarkdown, type LocMap } from '@screen-spec/shared';
import { Link } from '@/i18n/navigation';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatMessage } from '@/lib/format-message';
import { specMarkdownToText } from '@/lib/export/render-flow-html';
import type { ScreenFlowEntry, ScreenFlowStep } from '@/lib/flows/screen-flows';

export interface ScreenFlowsLabels {
  title: string;
  none: string;
  /** `{code} {name} {n} {total}` */
  position: string;
  prev: string;
  next: string;
  /** `{n} {total}` */
  stepOf: string;
}

function plain(loc: LocMap | null, language: string, primaryLanguage: string): string {
  const r = resolveForAuthoring(loc ?? {}, language, primaryLanguage);
  return r.kind === 'empty' ? '' : stripMarkdown(r.text);
}

/** A step as a one-line label: the screen for a screen step, the title for an off-screen step,
 * the remembered label for a broken one. */
function stepLabel(step: ScreenFlowStep, language: string, primaryLanguage: string): string {
  if (step.title) {
    // Spec Markdown with @ refs: plain prose, refs by their label, never the raw ref source.
    const r = resolveForAuthoring(step.title, language, primaryLanguage);
    return r.kind === 'empty' ? '' : specMarkdownToText(r.text, (_kind, _id, label) => label);
  }
  if (step.screenCode) return [step.screenCode, step.screenName].filter(Boolean).join(' ');
  return step.targetLabel ?? '';
}

/** "Thuộc luồng": every flow this screen is a step of, each linking to the flow reader. */
export function ScreenFlowsPanel({
  entries,
  projectId,
  language,
  primaryLanguage,
  labels,
}: {
  entries: ScreenFlowEntry[];
  projectId: string;
  language: string;
  primaryLanguage: string;
  labels: ScreenFlowsLabels;
}) {
  return (
    <section className="card mb-6 p-4 text-sm">
      <h2 className="mb-2 font-semibold">{labels.title}</h2>
      {entries.length === 0 ? (
        <p className="text-ink-muted">{labels.none}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {entries.map((e) => (
            <li key={e.flowId} className="flex flex-wrap items-center gap-2">
              <Link className="link" href={`/projects/${projectId}/flows/${e.flowId}`}>
                {formatMessage(labels.position, {
                  code: e.code,
                  name: plain(e.name, language, primaryLanguage),
                  n: e.position.index + 1,
                  total: e.position.total,
                })}
              </Link>
              {/* Spec §7: a flow not yet approved is marked wherever it shows, as on /guide. */}
              {e.status !== 'approved' && <StatusBadge status={e.status} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** ← prev · Step n/total · FL-xx · next →, for the flow the reader arrived through. Links go to
 * the nearest SCREEN step on each side, since an off-screen or broken step has no page -- so
 * "next" skips past a payment gateway to the screen after it. The link names the screen it opens;
 * a skipped step is named beside it, unlinked, in flow order, so the jump is visible. No screen on
 * a side: only the adjacent step's name shows, unlinked. */
export function ScreenFlowNav({
  focused,
  projectId,
  language,
  primaryLanguage,
  labels,
}: {
  focused: ScreenFlowEntry;
  projectId: string;
  language: string;
  primaryLanguage: string;
  labels: ScreenFlowsLabels;
}) {
  const pos = focused.position;
  const hrefFor = (step: ScreenFlowStep) =>
    `/projects/${projectId}/screens/${step.screenId}/view?flow=${encodeURIComponent(focused.flowId)}&step=${encodeURIComponent(step.id)}`;
  const label = (step: ScreenFlowStep) => stepLabel(step, language, primaryLanguage);
  const skippedPrev = pos.prev && pos.prev.id !== pos.prevScreen?.id ? pos.prev : null;
  const skippedNext = pos.next && pos.next.id !== pos.nextScreen?.id ? pos.next : null;

  return (
    <nav aria-label={focused.code} className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-sm">
      <span className="min-w-0 flex-1">
        {pos.prevScreen ? (
          <Link className="link" href={hrefFor(pos.prevScreen)} title={labels.prev}>
            ← {label(pos.prevScreen)}
          </Link>
        ) : (
          skippedPrev && <span className="text-ink-muted">←</span>
        )}
        {skippedPrev && <span className="text-ink-muted"> · {label(skippedPrev)}</span>}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <Link className="link text-ink-muted" href={`/projects/${projectId}/flows/${focused.flowId}`}>
          {formatMessage(labels.stepOf, { n: pos.index + 1, total: pos.total })} · {focused.code}
        </Link>
        {focused.status !== 'approved' && <StatusBadge status={focused.status} />}
      </span>
      <span className="min-w-0 flex-1 text-right">
        {skippedNext && <span className="text-ink-muted">{label(skippedNext)} · </span>}
        {pos.nextScreen ? (
          <Link className="link" href={hrefFor(pos.nextScreen)} title={labels.next}>
            {label(pos.nextScreen)} →
          </Link>
        ) : (
          skippedNext && <span className="text-ink-muted">→</span>
        )}
      </span>
    </nav>
  );
}
