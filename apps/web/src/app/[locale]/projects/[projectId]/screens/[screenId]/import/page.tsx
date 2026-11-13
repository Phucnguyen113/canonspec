import { notFound } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { prisma } from '@/lib/prisma';
import { requireProjectPage } from '@/lib/project-access';
import { FigmaImportForm } from '@/components/figma-import-form';
import { DesignManager, type DesignRow } from '@/components/design-manager';
import type { DriftSummary } from '@/lib/actions/design-drift';
import { recordPageView } from '@/lib/usage/record';
import { ProjectBreadcrumbs } from '@/components/project-breadcrumbs';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string; screenId: string }>;
};

export default async function ImportScreenPage({ params }: Props) {
  const { locale, projectId, screenId } = await params;
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { user, access } = await requireProjectPage(projectId);
  const { id: userId } = user;
  await recordPageView('screen-import-figma', { projectId, screenId });
  const canMutate = access.roles.has('editor');

  const t = await getTranslations('ImportPage');
  const managerT = await getTranslations('DesignManager');

  const screen = await prisma.screen.findUnique({ where: { id: screenId } });
  if (!screen || screen.projectId !== projectId) {
    notFound();
  }

  const credential = await prisma.figmaCredential.findUnique({ where: { userId } });

  const designs = await prisma.design.findMany({
    where: { screenId: screen.id },
    orderBy: { order: 'asc' },
    include: {
      figmaSnapshot: {
        include: { _count: { select: { candidates: true } } },
      },
      _count: { select: { nodes: true } },
    },
  });
  const designRows: DesignRow[] = designs.map((design) => ({
    id: design.id,
    label: design.label,
    order: design.order,
    backgroundImage: design.backgroundImage,
    candidateCount: design.figmaSnapshot?._count.candidates ?? 0,
    anchoredCount: design._count.nodes,
    // Only a Figma-imported design (figmaSnapshot present) can ever be checked -- a future
    // manual-upload design has neither and the "Check for updates" button stays hidden.
    canCheckDrift: design.source === 'figma' && !!design.figmaSnapshot,
    lastCheckedAt: design.figmaSnapshot?.lastCheckedAt?.toISOString() ?? null,
    driftSummary: (design.figmaSnapshot?.driftSummary as unknown as DriftSummary | null) ?? null,
  }));

  return (
    <div className="shell">
      <ProjectBreadcrumbs projectId={projectId} screen={{ name: screen.name, href: `/projects/${projectId}/screens/${screenId}/curate` }} current={t('title')} />

      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">
          {t('title')} <span className="font-normal text-ink-faint">&mdash; {screen.name}</span>
        </h1>
        {/* The form's success state also links to curate, but that link is gone the moment the
            author navigates away -- this header link is what makes curate reachable on a return
            visit without re-importing. */}
        <Link href={`/projects/${projectId}/screens/${screenId}/curate`} className="link shrink-0 text-sm">
          {t('goToCurateLink')}
        </Link>
      </div>

      <div className="mb-8">
        <DesignManager
          designs={designRows}
          canMutate={canMutate}
          labels={{
            title: managerT('title'),
            labelColumn: managerT('labelColumn'),
            candidatesColumn: managerT('candidatesColumn'),
            anchoredColumn: managerT('anchoredColumn'),
            renameButton: managerT('renameButton'),
            saveButton: managerT('saveButton'),
            cancelButton: managerT('cancelButton'),
            moveUpButton: managerT('moveUpButton'),
            moveDownButton: managerT('moveDownButton'),
            deleteButton: managerT('deleteButton'),
            // .raw(): interpolated client-side against the design being deleted, not known
            // at server-render time (see authoring-board.tsx's pickerPosition for the same
            // pattern).
            deleteConfirm: managerT.raw('deleteConfirm'),
            empty: managerT('empty'),
            checkButton: managerT('checkButton'),
            checkingButton: managerT('checkingButton'),
            closeButton: managerT('closeButton'),
            badgeNeverChecked: managerT('badgeNeverChecked'),
            badgeClean: managerT.raw('badgeClean'),
            badgeDrift: managerT.raw('badgeDrift'),
            willGoStaleHeading: managerT('willGoStaleHeading'),
            textChangedHeading: managerT('textChangedHeading'),
            movedHeading: managerT('movedHeading'),
            manualNeedsReviewHeading: managerT('manualNeedsReviewHeading'),
            unchangedLabel: managerT('unchangedLabel'),
            newAreaLabel: managerT('newAreaLabel'),
            movedDetail: managerT.raw('movedDetail'),
            textChangedDetail: managerT.raw('textChangedDetail'),
            previewNote: managerT('previewNote'),
            resyncButton: managerT('resyncButton'),
            resyncingButton: managerT('resyncingButton'),
            resyncConfirmHeading: managerT('resyncConfirmHeading'),
            resyncConfirmBody: managerT.raw('resyncConfirmBody'),
            resyncConfirmButton: managerT('resyncConfirmButton'),
            resyncCancelButton: managerT('resyncCancelButton'),
            resyncResultSummary: managerT.raw('resyncResultSummary'),
          }}
        />
      </div>

      <h2 className="mb-3 text-lg font-medium">{t('addDesignHeading')}</h2>

      {!canMutate ? (
        <p className="empty-state">{t('readOnlyNotice')}</p>
      ) : !credential ? (
        <p className="empty-state">
          {t('needsToken')}{' '}
          <Link href="/settings/figma-token" className="link">
            {t('needsTokenLink')}
          </Link>
        </p>
      ) : (
        <FigmaImportForm
          screenId={screen.id}
          curateHref={`/projects/${projectId}/screens/${screenId}/curate`}
          // Only prefills the FIRST design (schema calls designUrl "default URL prefilled for
          // the first design import"). Prefilling it for a second design hands the author a URL
          // that's guaranteed to collide with the already-imported-frame unique guard.
          defaultUrl={designRows.length === 0 ? (screen.designUrl ?? undefined) : undefined}
          labels={{
            bulkUrlsLabel: t('bulkUrlsLabel'),
            bulkUrlsPlaceholder: t('bulkUrlsPlaceholder'),
            addRow: t('addRow'),
            removeRow: t('removeRow'),
            importAll: t('importAll'),
            importingAll: t('importingAll'),
            retry: t('retry'),
            rowUrlLabel: t('rowUrlLabel'),
            rowLabelPlaceholder: t('rowLabelPlaceholder'),
            statusQueued: t('statusQueued'),
            statusRunning: t('statusRunning'),
            statusDone: t('statusDone'),
            statusFailed: t('statusFailed'),
            statusSkipped: t('statusSkipped'),
            statusHalted: t('statusHalted'),
            // .raw(): interpolated client-side against per-row counts not known at
            // server-render time (same pattern as DesignManager's deleteConfirm).
            progressSummary: t.raw('progressSummary'),
            candidatesFound: t.raw('candidatesFound'),
            duplicateInBatch: t('duplicateInBatch'),
            rateLimitHalted: t('rateLimitHalted'),
            emptyList: t('emptyList'),
            correctedUrlWarning: t('correctedUrlWarning'),
            goToCurate: t('goToCurate'),
            autoImportLabel: t('autoImportLabel'),
            autoImportHint: t('autoImportHint'),
            autoImportOffByRateLimit: t('autoImportOffByRateLimit'),
            autoImportOffByFailures: t('autoImportOffByFailures'),
            stopQueue: t('stopQueue'),
            stoppedNotice: t('stoppedNotice'),
          }}
        />
      )}
    </div>
  );
}
