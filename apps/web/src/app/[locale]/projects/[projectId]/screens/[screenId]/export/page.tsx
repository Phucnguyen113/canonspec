import { exportAcLabels, loadExportAcSection } from '@/lib/export/acceptance-criteria';
import { notFound } from 'next/navigation';
import { ScreenTabs } from '@/components/screen-tabs';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { screenChangeRequestBanner } from '@/lib/export/change-request-banner';
import { buildExportHtml, customerRefs } from '@/lib/export/build-html';
import { loadExportCoverage } from '@/lib/export/export-coverage';
import type { UiLocale } from '@canonspec/shared';
import { withBasePath } from '@/lib/base-path';
import { recordPageView } from '@/lib/usage/record';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';
import { ExportDownload } from '@/components/export-download';
import { hasSourcePieces } from '@/lib/reading/status';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string; screenId: string }>;
};

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default async function ExportScreenPage({ params }: Props) {
  const { locale, projectId, screenId } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { access } = await requireProjectPage(projectId);
  await recordPageView('screen-export', { projectId, screenId });
  const t = await getTranslations('ExportPage');
  const navT = await getTranslations('ExportNav');

  const screen = await prisma.screen.findUnique({
    where: { id: screenId },
    select: { id: true, projectId: true, screenId: true, name: true, status: true },
  });
  if (!screen || screen.projectId !== projectId) {
    notFound();
  }

  // Computed here just to show the size/warning before download -- the download route builds
  // its own copy independently rather than caching this one (simple, and export is a rare,
  // low-traffic action; not worth the extra plumbing to share a single build between requests).
  // No catch: a screen with no design builds fine now (business logic only), so a failure here is
  // a real fault and belongs to the error boundary -- not to a "not imported yet" message.
  const refs = await customerRefs(projectId, () => undefined);
  const banner = await screenChangeRequestBanner(screenId, navT.raw('changeRequestBanner'));
  const acceptanceCriteria = await loadExportAcSection(screenId, refs, locale, exportAcLabels(navT));
  const result = await buildExportHtml(screenId, locale as UiLocale, undefined, refs, {
    ...(banner ? { changeRequestBanner: banner } : {}),
    ...(acceptanceCriteria ? { acceptanceCriteria } : {}),
  });
  const coverage = await loadExportCoverage(screenId);
  // The option only where it changes the file: a screen with no source pieces exports as usual
  // (buildReadingContent), whatever the rest of the project has.
  const withSources = await hasSourcePieces(prisma, projectId, screen.screenId);

  return (
    <div className="shell">
      <div className="shell-narrow">
        <ProjectBreadcrumbs projectId={projectId} screen={{ name: screen.name, href: `/projects/${projectId}/screens/${screenId}/view` }} current={t('title')} />
        <ScreenTabs projectId={projectId} screenId={screenId} canEdit={access.roles.has('editor')} active={null} />

        <h1 className="mb-6 text-2xl font-extrabold">
          {t('title')} <span className="font-normal text-ink-faint">&mdash; {screen.name}</span>
        </h1>

        <div className="card mb-8 flex flex-col gap-3 p-5">
          <p className="text-sm text-ink-muted">
            {t('sizeLabel')}: <span className="font-medium text-ink">{formatSize(result.sizeBytes)}</span>
          </p>
          <ExportDownload
            href={withBasePath(`/${locale}/projects/${projectId}/screens/${screenId}/export/download`)}
            label={t('downloadButton')}
            reading={withSources ? { label: t('readingLabel'), hint: t('readingHint'), warning: t('readingWarning') } : undefined}
          />
          <p className="text-xs text-ink-faint">{t('offlineNote')}</p>
        </div>

        {/* Export is never gated on review status (validation session 1, plan.md: teams still
            need to share a draft early) -- these are notes, listed under the download rather
            than shouted above it, each with the place to fix it. */}
        {(() => {
          const notes = [
            screen.status !== 'approved' && t('notApprovedWarning'),
            ...(result && coverage
              ? [
                  coverage.excludedWritten > 0 && t('coverageExcludedWritten', { count: coverage.excludedWritten }),
                  coverage.exportedDraft > 0 && t('coverageExportedDraft', { count: coverage.exportedDraft }),
                  coverage.exportedUnwritten > 0 && t('coverageExportedUnwritten', { count: coverage.exportedUnwritten }),
                  coverage.excludedDraftLogic > 0 && t('coverageExcludedDraftLogic', { count: coverage.excludedDraftLogic }),
                  coverage.exportedAgentConfirmed > 0 && t('coverageAgentConfirmed', { count: coverage.exportedAgentConfirmed }),
                ]
              : []),
            ...(result?.warnings ?? []),
          ].filter((note): note is string => Boolean(note));
          if (notes.length === 0) return null;
          return (
            <section>
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold">{t('attentionTitle')}</h2>
                <Link href={`/projects/${projectId}/screens/${screenId}/curate`} className="link text-sm">
                  {t('coverageFixLink')}
                </Link>
              </div>
              <ul className="list flex flex-col">
                {notes.map((note) => (
                  <li key={note} className="flex gap-2.5 px-4 py-2.5 text-sm text-ink-muted">
                    <span aria-hidden className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-warning-text" />
                    {note}
                  </li>
                ))}
              </ul>
            </section>
          );
        })()}
      </div>
    </div>
  );
}
