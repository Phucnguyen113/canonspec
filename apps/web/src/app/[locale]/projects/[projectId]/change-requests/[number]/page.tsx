import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { OPEN_CHANGE_REQUEST_STATUSES } from '@canonspec/shared';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { recordPageView } from '@/lib/usage/record';
import { formatDate } from '@/lib/format-date';
import { loadChangeRequestPage } from '@/lib/change-request/page-data';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { ChangeRequestStatusTag } from '@/components/change-request-status-tag';
import { StatusBadge } from '@/components/ui/status-badge';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ locale: string; projectId: string; number: string }> };

const EVENT_ACTIONS = new Set([
  'created', 'members_added', 'scope_approved', 'expansion_approved', 'member_removed', 'text_edited', 'submitted', 'approved', 'rejected', 'cancelled',
]);
const MEMBER_KINDS = new Set(['screen', 'flow', 'overview', 'shared_spec']);

/** View-only page for one change request. Agents change it over MCP; the web never does. Title,
 * reason and notes are user/agent text and are rendered as text only. */
export default async function ChangeRequestPage({ params }: Props) {
  const { locale, projectId, number } = await params;
  setRequestLocale(locale);

  await requireProjectPage(projectId);
  await recordPageView('project-change-request', { projectId });
  const t = await getTranslations('ChangeRequests');
  const nav = await getTranslations('Nav');

  const cr = await loadChangeRequestPage(projectId, number);
  if (!cr) notFound();
  const isOpen = (OPEN_CHANGE_REQUEST_STATUSES as readonly string[]).includes(cr.status);

  return (
    <div className="shell">
      <ProjectBreadcrumbs projectId={projectId} current={`${nav('changeRequests')} / ${cr.code}`} />

      <div className="page-header">
        <div>
          <h1 className="text-xl font-extrabold sm:text-2xl">
            <span className="font-mono">{cr.code}</span> <span className="font-normal">{cr.title}</span>
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-muted">
            <ChangeRequestStatusTag status={cr.status} />
            <span>{t(cr.kind === 'reopen' ? 'kind.reopen' : 'kind.explicit')}</span>
            <span>
              {t('createdLine', {
                user: cr.events[0]?.actorName ?? t('unknownUser'),
                date: formatDate(cr.createdAt, locale),
              })}
              {cr.createdVia === 'agent' ? ` ${t('viaAgent')}` : ''}
            </span>
          </p>
        </div>
      </div>

      <section className="mb-6">
        <h2 className="mb-2 text-base font-bold">{t('reasonHeading')}</h2>
        <p className="whitespace-pre-wrap text-sm">{cr.reason.trim() ? cr.reason : t('reopenedReason', { code: cr.code })}</p>
      </section>

      <p role="status" className="mb-4 rounded-lg border border-line bg-surface-2 px-4 py-3 text-sm">
        {t('viewOnlyNotice', { code: cr.code })}
      </p>
      {cr.isBackfill && isOpen && (
        <p role="status" className="mb-4 rounded-lg border border-line bg-warning-soft px-4 py-3 text-sm">{t('backfillNote')}</p>
      )}

      <section className="mb-8">
        <h2 className="mb-2 text-base font-bold">{t('membersHeading')}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-ink-faint">
                <th className="py-2 pr-4 font-medium">{t('colKind')}</th>
                <th className="py-2 pr-4 font-medium">{t('colTarget')}</th>
                {isOpen && <th className="py-2 pr-4 font-medium">{t('colReviewStatus')}</th>}
                <th className="py-2 font-medium">{t('colMarkers')}</th>
              </tr>
            </thead>
            <tbody>
              {cr.members.map((m) => {
                const href = cr.memberHrefs[m.id];
                const label = (
                  <>
                    <span className="font-mono">{m.targetCode}</span> {m.targetName}
                  </>
                );
                const diff = m.screenDiff;
                return (
                  <tr key={m.id} className="border-b border-line align-top">
                    <td className="py-2 pr-4">{MEMBER_KINDS.has(m.kind) ? t(`memberKind.${m.kind}`) : m.kind}</td>
                    <td className="py-2 pr-4">
                      {href ? <Link href={href} className="text-accent-text hover:underline">{label}</Link> : <span>{label} <span className="text-ink-faint">({t('targetGone')})</span></span>}
                      {m.kind === 'screen' && diff && (
                        <div className="mt-2 grid gap-1 text-xs text-ink-muted">
                          {(['added', 'changed', 'removed'] as const).map((k) => (
                            <p key={k}>
                              <span className="font-medium">{t(`diff.${k}`)}:</span>{' '}
                              {diff[k].length ? <span className="font-mono">{diff[k].join(', ')}</span> : t('diffNone')}
                            </p>
                          ))}
                        </div>
                      )}
                      {m.kind !== 'screen' && isOpen && (
                        <p className="mt-1 text-xs text-ink-muted">{t('changedSinceJoined', { answer: m.changed ? t('yes') : t('no') })}</p>
                      )}
                    </td>
                    {isOpen && <td className="py-2 pr-4">{m.status !== null && <StatusBadge status={m.status} />}</td>}
                    <td className="py-2">
                      <span className="flex flex-wrap gap-1.5">
                        {m.changed && isOpen && m.kind === 'screen' && <span className="tag tag-accent">{t('markerChanged')}</span>}
                        {m.isNew && <span className="tag tag-neutral">{t('markerNew')}</span>}
                        {m.pending && isOpen && <span className="tag tag-warning">{t('markerPending')}</span>}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {cr.acToReview.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-2 text-base font-bold">{t('acHeading')}</h2>
          <ul className="grid gap-2 text-sm">
            {cr.acToReview.map((ac) => (
              <li key={`${ac.screenCode}/${ac.acCode}`} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-mono">{ac.screenCode} / {ac.acCode}</span>
                <span className="font-mono text-ink-muted">{ac.targetItemCodes.join(', ')}</span>
                {ac.targetRemoved ? <span className="tag tag-danger">{t('acTargetRemoved')}</span> : ac.revisedInCr && <span className="tag tag-accent">{t('acRevised')}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mb-8">
        <h2 className="mb-2 text-base font-bold">{t('timelineHeading')}</h2>
        <ol className="grid gap-3 text-sm">
          {cr.events.map((e, i) => (
            <li key={i} className="border-l-2 border-line pl-3">
              <p>
                <span className="font-medium">{EVENT_ACTIONS.has(e.action) ? t(`event.${e.action}`) : e.action}</span>{' '}
                <span className="text-ink-muted">
                  {e.actorName ?? t('unknownUser')}{e.via === 'agent' ? ` ${t('viaAgent')}` : ''} &middot; {formatDate(e.createdAt, locale)}
                </span>
              </p>
              {e.note && <p className="mt-1 whitespace-pre-wrap text-ink-muted">{e.note}</p>}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
