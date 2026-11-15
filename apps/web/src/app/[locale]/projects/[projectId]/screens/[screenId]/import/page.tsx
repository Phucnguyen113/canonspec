import { notFound } from 'next/navigation';
import { ScreenTabs } from '@/components/screen-tabs';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { prisma } from '@/lib/prisma';
import { requireProjectPage } from '@/lib/project-access';
import { FigmaImportForm } from '@/components/figma-import-form';
import { DesignManager } from '@/components/design-manager';
import { DesignSourceTabs } from '@/components/design-source-tabs';
import { HtmlDesignForm } from '@/components/html-design-form';
import { ImageDesignForm } from '@/components/image-design-form';
import { toDesignRow } from '@/lib/design-row';
import { listRevisionsForDesigns } from '@/lib/design-history/mcp-read';
import { restorableRevisionNumbers } from '@/lib/design-history/restore';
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
  const sourceT = await getTranslations('DesignSource');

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
  const designRows = designs.map(toDesignRow);
  const history = Object.fromEntries(await listRevisionsForDesigns(designs));
  const restorable = canMutate && screen.status !== 'approved' ? await restorableRevisionNumbers(designs) : {};
  const curateHref = `/projects/${projectId}/screens/${screenId}/curate`;

  const uploadErrors = {
    errorLocked: sourceT('errors.errorLocked'),
    errorRetry: sourceT.raw('errors.errorRetry') as string,
    errorRendererUnavailable: sourceT('errors.errorRendererUnavailable'),
    errorRendererBusy: sourceT('errors.errorRendererBusy'),
    errorRendererDownloading: sourceT('errors.errorRendererDownloading'),
    errorRendererFailed: sourceT('errors.errorRendererFailed'),
    errorRendererDisabled: sourceT('errors.errorRendererDisabled'),
    errorTooLarge: sourceT('errors.errorTooLarge'),
    errorGeneric: sourceT('errors.errorGeneric'),
  };
  // .raw() where the string carries {placeholders} filled client-side (same as the other forms).
  const raw = (key: string) => sourceT.raw(key) as string;
  const htmlLabels = {
    fileLabel: sourceT('html.fileLabel'),
    fileHint: sourceT('html.fileHint'),
    widthLabel: sourceT('html.widthLabel'),
    widthDesktop: sourceT('html.widthDesktop'),
    widthMobile: sourceT('html.widthMobile'),
    widthCustom: sourceT('html.widthCustom'),
    widthCustomLabel: sourceT('html.widthCustomLabel'),
    widthInvalid: sourceT('html.widthInvalid'),
    analyze: sourceT('html.analyze'),
    analyzing: sourceT('html.analyzing'),
    foundHeading: raw('html.foundHeading'),
    wholePageNote: sourceT('html.wholePageNote'),
    sectionWidth: raw('html.sectionWidth'),
    sectionDefaultWidth: raw('html.sectionDefaultWidth'),
    noneSelected: sourceT('html.noneSelected'),
    warningsHeading: sourceT('html.warningsHeading'),
    create: sourceT('html.create'),
    creating: sourceT('html.creating'),
    violationsHeading: sourceT('html.violationsHeading'),
    violationLine: raw('html.violationLine'),
    createdHeading: sourceT('html.createdHeading'),
    candidates: raw('html.candidates'),
    noSuggestions: sourceT('html.noSuggestions'),
    goToCurate: sourceT('html.goToCurate'),
  };
  const imageLabels = {
    fileLabel: sourceT('image.fileLabel'),
    fileHint: sourceT('image.fileHint'),
    labelLabel: sourceT('image.labelLabel'),
    upload: sourceT('image.upload'),
    uploading: sourceT('image.uploading'),
    done: raw('image.done'),
    noSuggestions: sourceT('image.noSuggestions'),
    goToCurate: sourceT('image.goToCurate'),
  };

  return (
    <div className="shell">
      <ProjectBreadcrumbs projectId={projectId} screen={{ name: screen.name, href: `/projects/${projectId}/screens/${screenId}/curate` }} current={t('title')} />
      <ScreenTabs projectId={projectId} screenId={screenId} canEdit={access.roles.has('editor')} active={null} />

      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-extrabold">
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
          projectId={projectId}
          screenId={screen.id}
          history={history}
          restorable={restorable}
          canMutate={canMutate}
          canReplace={canMutate && screen.status !== 'approved'}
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
            sourceHtml: sourceT('sourceHtml'),
            sourceImage: sourceT('sourceImage'),
            downloadHtml: managerT('downloadHtml'),
            replaceHtml: managerT('replaceHtml'),
            replace: {
              ...uploadErrors,
              fileLabel: managerT('replace.fileLabel'),
              widthLabel: sourceT('html.widthLabel'),
              widthDesktop: sourceT('html.widthDesktop'),
              widthMobile: sourceT('html.widthMobile'),
              widthCustom: sourceT('html.widthCustom'),
              widthCustomLabel: sourceT('html.widthCustomLabel'),
              widthInvalid: sourceT('html.widthInvalid'),
              preview: managerT('replace.preview'),
              previewing: managerT('replace.previewing'),
              apply: managerT('replace.apply'),
              applying: managerT('replace.applying'),
              cancel: managerT('replace.cancel'),
              replacedLine: managerT.raw('replace.replacedLine'),
              createdLine: managerT.raw('replace.createdLine'),
              replacedDoneLine: managerT.raw('replace.replacedDoneLine'),
              createdDoneLine: managerT.raw('replace.createdDoneLine'),
              untouchedLine: managerT.raw('replace.untouchedLine'),
              keptLine: managerT.raw('replace.keptLine'),
              upgradedLine: managerT.raw('replace.upgradedLine'),
              staleLine: managerT.raw('replace.staleLine'),
              rematchedLine: managerT.raw('replace.rematchedLine'),
              anchoredLine: managerT.raw('replace.anchoredLine'),
              demotedHeading: managerT.raw('replace.demotedHeading'),
              demotedLine: managerT.raw('replace.demotedLine'),
              movedLine: managerT.raw('replace.movedLine'),
              demotedHint: managerT('replace.demotedHint'),
              errorSourceChanged: managerT('replace.errorSourceChanged'),
              nothingToReview: managerT('replace.nothingToReview'),
              pendingReviewLine: managerT.raw('replace.pendingReviewLine'),
              appliedHeading: managerT('replace.appliedHeading'),
              warningsHeading: sourceT('html.warningsHeading'),
            },
          }}
        />
      </div>

      <h2 className="mb-3 text-lg font-medium">{t('addDesignHeading')}</h2>

      {!canMutate ? (
        <p className="empty-state">{t('readOnlyNotice')}</p>
      ) : (
        <DesignSourceTabs
          // Figma first for someone who has already saved a token, HTML for everyone else.
          defaultTab={credential ? 'figma' : 'html'}
          labels={{ figma: sourceT('tabFigma'), html: sourceT('tabHtml'), image: sourceT('tabImage') }}
          panels={{
            figma: !credential ? (
              <p className="empty-state">
                {t('needsToken')}{' '}
                <Link href="/settings/figma-token" className="link">
                  {t('needsTokenLink')}
                </Link>
              </p>
            ) : (
              <FigmaImportForm
          screenId={screen.id}
          curateHref={curateHref}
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
            ),
            html: <HtmlDesignForm screenId={screen.id} curateHref={curateHref} labels={{ ...uploadErrors, ...htmlLabels }} />,
            image: <ImageDesignForm screenId={screen.id} curateHref={curateHref} labels={{ ...uploadErrors, ...imageLabels }} />,
          }}
        />
      )}
    </div>
  );
}
