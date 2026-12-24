import { notFound } from 'next/navigation';
import { localModeEnabled } from '@/lib/local-mode-core';
import { ScreenTabs } from '@/components/screen-tabs';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import { requireProjectPage } from '@/lib/project-access';
import { withBasePath } from '@/lib/base-path';
import { prisma } from '@/lib/prisma';
import { toNodeDTO, toSectionDTO, toSpecDetailDTO, type SpecDetailDTO } from '@/lib/node-dto';
import { toCandidateDTO } from '@/lib/candidate-dto';
import { toNodeCommentDTO, toReviewEventDTO, type NodeCommentDTO } from '@/lib/review-dto';
import { buildReviewGateLabels } from '@/lib/review-gate-labels';
import { loadSubmitReadiness } from '@/lib/spec-write/submit-readiness';
import { AuthoringBoard } from '@/components/authoring-board';
import { ChangeRequestBanner, changeRequestPath } from '@/components/change-request-banner';
import { changeRequestAnnotation } from '@/lib/change-request/read';
import { ReviewGatePanel } from '@/components/review-gate-panel';
import { DesignChangesBanner } from '@/components/design-changes-banner';
import { itemCodeLabel, locTextOrAny, refKeysIn, type LocMap, type UiLocale } from '@canonspec/shared';
import { countBrokenRefsOnScreen, loadRefTargets } from '@/lib/spec-graph/load-graph';
import { SpecRefProvider } from '@/components/spec-ref-context';
import { ScreenBacklinksButton } from '@/components/screen-backlinks-button';
import { recordPageView } from '@/lib/usage/record';
import { Breadcrumbs } from '@/components/ui/breadcrumbs';
import { shortDesignLabels } from '@/lib/design-labels';
import { acCountsByNode, acPreviewByNode, listAcCore } from '@/lib/ac/ac-read-core';
import { acPermissions, applyAcFilter, parseAcFilter } from '@/lib/ac/ac-view';
import { AcPanel } from '@/components/ac/ac-panel';
import type { AcLabels } from '@/components/ac/ac-types';
import { ScreenRealtime } from '@/components/realtime/screen-realtime';
import { PresenceBar } from '@/components/realtime/presence-bar';

export const dynamic = 'force-dynamic';

type Props = {
  params: Promise<{ locale: string; projectId: string; screenId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function CurateScreenPage({ params, searchParams }: Props) {
  const { locale, projectId, screenId } = await params;
  const query = await searchParams;
  const one = (key: string) => {
    const value = query[key];
    return Array.isArray(value) ? value[0] : value;
  };
  const requestedDesignId = one('design');
  const requestedItemId = one('item');
  const tab = one('tab') === 'ac' ? 'ac' : 'board';
  setRequestLocale(locale);

  // Gate at the data source, not in layout.tsx (a layout does not re-render on client-side
  // navigation). No access to this project is a 404, exactly like a project that does not exist.
  const { user, access } = await requireProjectPage(projectId);
  const { id: userId } = user;
  await recordPageView('screen-curate', { projectId, screenId });

  const t = await getTranslations('CuratePage');
  const authoringT = await getTranslations('AuthoringBoard');
  const commentT = await getTranslations('Comments');
  const historyT = await getTranslations('History');
  const reviewGateT = await getTranslations('ReviewGate');
  const sharedSpecT = await getTranslations('SharedSpec');

  // Light shell shared by both tabs. The board's heavy data (specs, comments, review events) is
  // loaded below only for tab=board.
  const screen = await prisma.screen.findUnique({
    where: { id: screenId },
    include: {
      nodes: { orderBy: { badgeNumber: 'asc' } },
      sections: { orderBy: { order: 'asc' } },
      designs: {
        orderBy: { order: 'asc' },
        include: { _count: { select: { nodes: true } } },
      },
      // Whether an item counts as written is a project-level decision now, so the board cannot
      // compute its own badges without it.
      project: { select: { name: true, languages: true, primaryLanguage: true } },
    },
  });
  if (!screen || screen.projectId !== projectId) {
    notFound();
  }
  // Only the project editor role mutates; an approved screen is locked for everyone, admin
  // included, until reopened (Phase 5) -- assertScreenEditable is the real enforcement,
  // this only keeps the board from offering controls that would just 403/throw.
  const canMutate = access.roles.has('editor') && screen.status !== 'approved';

  const isBoard = tab === 'board';
  const boardNodes = isBoard
    ? await prisma.node.findMany({
        where: { screenId: screen.id },
        include: {
          spec: { include: { sharedSpec: true } },
          comments: { orderBy: { createdAt: 'asc' }, include: { author: { select: { name: true, githubLogin: true } } } },
        },
        orderBy: { badgeNumber: 'asc' },
      })
    : [];
  const reviewEvents = isBoard
    ? await prisma.reviewEvent.findMany({
        where: { screenId: screen.id },
        orderBy: { createdAt: 'desc' },
        include: { actor: { select: { name: true, githubLogin: true } } },
      })
    : [];
  const specsByNodeId: Record<string, SpecDetailDTO> = {};
  const commentsByNodeId: Record<string, NodeCommentDTO[]> = {};
  for (const node of boardNodes) {
    if (node.spec) specsByNodeId[node.id] = toSpecDetailDTO(node.spec);
    commentsByNodeId[node.id] = node.comments.map(toNodeCommentDTO);
  }
  // ?item= is as untrusted as ?design= (a deep-link from an agent's answer can be stale): only an
  // id on THIS screen counts, and an explicit ?design= still wins over the item's own design.
  const linkedItem = screen.nodes.find((node) => node.id === requestedItemId) ?? null;
  const design =
    screen.designs.find((d) => d.id === requestedDesignId) ??
    screen.designs.find((d) => d.id === linkedItem?.designId) ??
    screen.designs[0];
  // Loaded separately from the design list above, and only for the active one -- a
  // table-scale screen can have ~450 candidates per design, so pulling every design's pool
  // on every render (instead of just the one being viewed) doesn't scale with design count.
  const snapshot = isBoard && design
    ? await prisma.figmaSnapshot.findUnique({
        where: { designId: design.id },
        include: { candidates: { orderBy: { badge: 'asc' } } },
      })
    : null;
  const crAnnotation = await changeRequestAnnotation(prisma, { kind: 'screen', targetId: screen.id });
  const crHref = crAnnotation ? changeRequestPath(projectId, crAnnotation.code) : undefined;
  const submitReadiness = isBoard ? await loadSubmitReadiness(screen.id) : null;
  const brokenRefCount = isBoard ? await countBrokenRefsOnScreen(screen.id) : 0;
  // Chip labels for every ref already written on this screen, in one targeted query per kind --
  // not the whole project graph, which only the item panel's backlinks need (and load on open).
  const refKeys = refKeysIn(boardNodes.map((node) => (node.spec?.logic as LocMap | undefined) ?? null));
  const contentLanguage = screen.project.languages.includes(locale) ? locale : screen.project.primaryLanguage;
  // The AC tab's picker registers what it picks; it has no stored refs to label up front.
  const refTargets = isBoard ? await loadRefTargets(projectId, refKeys, contentLanguage) : {};

  // AC tab data. Authorization is the requireProjectPage above (read = anyone who can see the
  // project); editing affordances (Task 9) are gated by acPermissions, never by screen status.
  const acT = await getTranslations('AcceptanceCriteria');
  const curateHref = `/projects/${projectId}/screens/${screenId}/curate`;
  const keepDesign = requestedDesignId ? `design=${encodeURIComponent(requestedDesignId)}` : '';
  const boardHref = keepDesign ? `${curateHref}?${keepDesign}` : curateHref;
  const acBaseHref = `${curateHref}?tab=ac${keepDesign ? `&${keepDesign}` : ''}`;
  const [acCounts, acPreviews] = isBoard
    ? await Promise.all([acCountsByNode(screen.id), acPreviewByNode(screen.id)])
    : [new Map<string, number>(), new Map<string, { code: string; then: string }[]>()];
  const acForNode = {
    labels: { title: acT('forNodeTitle'), then: acT('then'), viewAll: acT.raw('forNodeViewAll') as string, none: acT('forNodeNone') },
    acHref: acBaseHref,
    byNode: Object.fromEntries([...acCounts].map(([id, count]) => [id, { count, preview: acPreviews.get(id) ?? [] }])),
  };
  const acData = tab === 'ac' ? await listAcCore(screen.id) : null;
  const acFilter = parseAcFilter(
    new URLSearchParams(Object.entries(query).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as [string, string]] : []))),
  );
  const { canEdit: canEditAc } = acPermissions(access.roles);
  const acLabels: AcLabels = {
    fixtureTitle: acT('fixtureTitle'),
    fixtureEmpty: acT('fixtureEmpty'),
    uncoveredLine: acT.raw('uncoveredLine'),
    uncoveredLineOne: acT.raw('uncoveredLineOne'),
    allCovered: acT('allCovered'),
    lastEdited: acT.raw('lastEdited'),
    showCodes: acT('showCodes'),
    filterSection: acT('filterSection'),
    filterRule: acT('filterRule'),
    filterStatus: acT('filterStatus'),
    filterVerify: acT('filterVerify'),
    filterAll: acT('filterAll'),
    noSection: acT('noSection'),
    statusSuggested: acT('statusSuggested'),
    statusConfirmed: acT('statusConfirmed'),
    verifyAuto: acT('verifyAuto'),
    verifyManual: acT('verifyManual'),
    given: acT('given'),
    when: acT('when'),
    then: acT('then'),
    noTarget: acT('noTarget'),
    suggestedBadge: acT('suggestedBadge'),
    result: { ok: acT('resultOk'), ng: acT('resultNg'), hold: acT('resultHold'), na: acT('resultNa') },
    specChanged: acT('specChanged'),
    specChangedTitle: acT('specChangedTitle'),
    copyForQa: acT('copyForQa'),
    copied: acT('copied'),
    copyFailed: acT('copyFailed'),
    empty: acT('empty'),
    noMatch: acT('noMatch'),
    clearFilters: acT('clearFilters'),
    countLine: acT.raw('countLine'),
    addAc: acT('addAc'),
    addAcForRule: acT('addAcForRule'),
    editAc: acT('editAc'),
    save: acT('save'),
    saving: acT('saving'),
    cancel: acT('cancel'),
    deleteAc: acT('deleteAc'),
    deleteConfirm: acT.raw('deleteConfirm'),
    confirmOne: acT('confirmOne'),
    confirmAll: acT.raw('confirmAll'),
    moveUp: acT('moveUp'),
    moveDown: acT('moveDown'),
    insertRef: acT('insertRef'),
    targetsLabel: acT('targetsLabel'),
    addTarget: acT('addTarget'),
    removeTarget: acT('removeTarget'),
    sectionLabel: acT('sectionLabel'),
    verifyLabel: acT('verifyLabel'),
    newAcTitle: acT('newAcTitle'),
    fixtureEdit: acT('fixtureEdit'),
    fixtureSave: acT('fixtureSave'),
    fixtureCancel: acT('fixtureCancel'),
    fixturePlaceholder: acT('fixturePlaceholder'),
    errConflict: acT('errConflict'),
    deletedWhileEditing: acT('deletedWhileEditing'),
    errFixtureConflict: acT('errFixtureConflict'),
    reload: acT('reload'),
    errTarget: acT('errTarget'),
    errEmpty: acT('errEmpty'),
    errInvalid: acT('errInvalid'),
    errGeneric: acT('errGeneric'),
    reorderHint: acT('reorderHint'),
    targetSearch: acT('targetSearch'),
    tsvHeaders: [acT('tsvAc'), acT('tsvRule'), acT('given'), acT('when'), acT('then'), acT('tsvVerify'), acT('tsvResult')],
  };
  const acItems = acData ? applyAcFilter(acData.items, acFilter) : [];
  const acRules = screen.nodes
    .filter((n) => n.specScope === 'screen' && n.include)
    .sort((a, b) => (a.ruleNumber ?? 0) - (b.ruleNumber ?? 0) || a.badgeNumber - b.badgeNumber)
    .map((n) => ({ id: n.id, code: itemCodeLabel({ specScope: n.specScope, badge: n.badgeNumber, ruleNumber: n.ruleNumber, externalKey: n.externalKey }), name: n.itemName as unknown as LocMap }));

  const acNodes = [...screen.nodes]
    .sort((a, b) => a.badgeNumber - b.badgeNumber)
    .map((n) => ({
      id: n.id,
      code: itemCodeLabel({ specScope: n.specScope, badge: n.badgeNumber, ruleNumber: n.ruleNumber, externalKey: n.externalKey }),
      name: locTextOrAny(n.itemName as unknown as LocMap, contentLanguage),
      isRule: n.specScope === 'screen',
    }));

  const designTabLabels = shortDesignLabels(screen.designs.map((d) => d.label));
  // Realtime labels ("#12 Name") for toasts and the presence tooltips -- every node, both tabs.
  const nodeLabels = Object.fromEntries(
    screen.nodes.map((n) => [
      n.id,
      `${itemCodeLabel({ specScope: n.specScope, badge: n.badgeNumber, ruleNumber: n.ruleNumber, externalKey: n.externalKey })} ${locTextOrAny(n.itemName as unknown as LocMap, contentLanguage)}`.trim(),
    ]),
  );

  return (
    <ScreenRealtime screenId={screen.id} selfUserId={userId} nodeLabels={nodeLabels}>
    <div className="shell-wide">
      <Breadcrumbs items={[{ label: screen.project.name, href: `/projects/${projectId}` }, { label: screen.name }, { label: t('crumbCurate') }]} />
      <ScreenTabs projectId={projectId} screenId={screenId} canEdit={access.roles.has('editor')} active={'curate'} />

      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h1 className="min-w-0 text-2xl font-extrabold">
            {screen.name} <span className="font-mono text-base font-normal text-ink-faint">{screen.screenId}</span>
          </h1>
          <PresenceBar />
        </div>
        {/* Outside every `design`/`designs.length` check on purpose -- this is the only
            always-available way back to the Figma import form once a design exists. */}
        <div className="flex shrink-0 items-center gap-2">
          <ScreenBacklinksButton screenId={screen.id} />
          <Link href={`/projects/${projectId}/screens/${screenId}/import`} className="btn btn-outline btn-sm">
            {t('designsButton')}
          </Link>
          <Link href={`/projects/${projectId}/screens/${screenId}/import-excel`} className="btn btn-outline btn-sm">
            {t('importExcelButton')}
          </Link>
        </div>
      </div>

      {crAnnotation && crHref && <ChangeRequestBanner annotation={crAnnotation} href={crHref} />}

      {isBoard && submitReadiness && (
      <div className="mb-6">
        <ReviewGatePanel
          screenId={screen.id}
          projectRoles={[...access.roles]}
          initialStatus={screen.status}
          initialEvents={reviewEvents.map(toReviewEventDTO)}
          labels={buildReviewGateLabels(reviewGateT)}
          submitReadiness={submitReadiness}
          brokenRefCount={brokenRefCount}
          changeRequestHref={crHref}
          reopenNote={localModeEnabled() ? 'optional' : 'required'}
        />
        {screen.status === 'review' && (
          <div className="mt-3">
            <DesignChangesBanner projectId={projectId} screenId={screen.id} locale={locale} />
          </div>
        )}
      </div>
      )}

      {/* One scrolling row, not three wrapped ones: Figma frame names run past 60 characters and
          mostly repeat each other ("Ad_JF_002|Create JF_Input default", "…_Input_1 schedule"), so
          each tab shows only the part that differs and keeps the full name as its tooltip. */}
      <div className="mb-4 flex gap-1.5" role="tablist" aria-label={acT('tabsLabel')}>
        {(
          [
            ['board', boardHref, acT('tabBoard')],
            ['ac', acBaseHref, acT('tabAc')],
          ] as const
        ).map(([key, href, label]) => (
          <Link
            key={key}
            href={href}
            role="tab"
            aria-selected={tab === key}
            className={`rounded-md border px-3 py-1.5 text-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              tab === key
                ? 'border-accent bg-accent-soft font-medium text-accent-text'
                : 'border-line text-ink-muted hover:border-line-strong hover:bg-surface-2 hover:text-ink'
            }`}
          >
            {label}
          </Link>
        ))}
      </div>

      {tab === 'board' && screen.designs.length > 1 && (
        <div className="-mx-1 mb-4 flex gap-1.5 overflow-x-auto px-1 pb-1" role="tablist" aria-label={t('designTabsLabel')}>
          {screen.designs.map((d, index) => (
            <Link
              key={d.id}
              href={`/projects/${projectId}/screens/${screenId}/curate?design=${d.id}`}
              role="tab"
              title={d.label}
              aria-selected={d.id === design?.id}
              className={`flex max-w-[16rem] shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                d.id === design?.id
                  ? 'border-accent bg-accent-soft font-medium text-accent-text'
                  : 'border-line text-ink-muted hover:border-line-strong hover:bg-surface-2 hover:text-ink'
              }`}
            >
              <span className="truncate">{designTabLabels[index]}</span>
              <span className={`shrink-0 rounded px-1 text-xs tabular-nums ${d._count.nodes > 0 ? 'bg-surface-2 text-ink-muted' : 'text-ink-faint'}`}>{d._count.nodes}</span>
            </Link>
          ))}
        </div>
      )}

      {tab === 'ac' && acData ? (
        <SpecRefProvider
          projectId={projectId}
          screenId={screen.id}
          locale={locale as UiLocale}
          languages={screen.project.languages}
          primaryLanguage={screen.project.primaryLanguage}
          initialTargets={refTargets}
          resolvedKeys={[]}
        >
        <AcPanel
          screenId={screen.id}
          canEdit={canEditAc}
          baseHref={acBaseHref}
          filter={acFilter}
          items={acItems}
          totalCount={acData.items.length}
          existingIds={acData.items.map((i) => i.id)}
          fixture={acData.fixture}
          uncoveredRules={acData.uncoveredRules}
          allRules={acRules}
          nodes={acNodes}
          lastEditedAt={acData.lastEditedAt}
          sections={screen.sections.map((sec) => ({ id: sec.id, label: `${sec.code} ${locTextOrAny(sec.name as unknown as LocMap, contentLanguage)}`.trim() }))}
          lang={contentLanguage}
          locale={locale}
          labels={acLabels}
        />
        </SpecRefProvider>
      ) : (
        <SpecRefProvider
          projectId={projectId}
          screenId={screen.id}
          locale={locale as UiLocale}
          languages={screen.project.languages}
          primaryLanguage={screen.project.primaryLanguage}
          initialTargets={refTargets}
          resolvedKeys={refKeys}
        >
          <AuthoringBoard
            key={design?.id ?? 'no-design'}
            screenId={screen.id}
            projectId={projectId}
            canMutate={canMutate}
            design={
              design
                ? { id: design.id, backgroundUrl: withBasePath(design.backgroundImage), width: design.width, height: design.height }
                : null
            }
            addDesignHref={`/projects/${projectId}/screens/${screenId}/import`}
            initialSelectedItemId={linkedItem?.id ?? null}
            designs={screen.designs.map((d) => ({ id: d.id, label: d.label }))}
            specLanguages={screen.project.languages}
            locPreviewLabels={{ fallbackNote: sharedSpecT.raw('fallbackNote'), empty: sharedSpecT('emptyText') }}
            primaryLanguage={screen.project.primaryLanguage}
            initialItems={boardNodes.map(toNodeDTO)}
            acForNode={acForNode}
            candidates={(snapshot?.candidates ?? []).map(toCandidateDTO)}
            initialSections={screen.sections.map(toSectionDTO)}
            initialSpecs={specsByNodeId}
            poolVersion={snapshot?.poolVersion?.toISOString() ?? null}
            locale={locale as UiLocale}
            currentUserId={userId}
            canResolveAnyComment={access.roles.has('reviewer')}
            initialComments={commentsByNodeId}
            commentLabels={{
              title: commentT('title'),
              placeholder: commentT('placeholder'),
              postButton: commentT('postButton'),
              posting: commentT('posting'),
              resolveButton: commentT('resolveButton'),
              unresolveButton: commentT('unresolveButton'),
              resolvedTag: commentT('resolvedTag'),
              empty: commentT('empty'),
              // .raw(): interpolated client-side against the live unresolved-comment count per
              // item, not known at server-render time (same pattern as AuthoringBoard's
              // pickerPosition/untranslatedHint).
              badgeTag: commentT.raw('badgeTag'),
            }}
            historyLabels={{
              tabLabel: historyT('tabLabel'),
              empty: historyT('empty'),
              selectHint: historyT('selectHint'),
              compareWithCurrentButton: historyT('compareWithCurrentButton'),
              currentLabel: historyT('currentLabel'),
              restoreButton: historyT('restoreButton'),
              restoring: historyT('restoring'),
              diffFieldColumn: historyT('diffFieldColumn'),
              noChangesNotice: historyT('noChangesNotice'),
              sectionDegradedNotice: historyT('sectionDegradedNotice'),
              restoredNotice: historyT('restoredNotice'),
              noSectionValue: historyT('noSectionValue'),
            }}
            labels={{
              clickHint: authoringT('clickHint'),
              canvasTooNarrow: authoringT('canvasTooNarrow'),
              noDesignTitle: authoringT('noDesignTitle'),
              addDesignLink: authoringT('addDesignLink'),
              noCandidateHint: authoringT('noCandidateHint'),
              drawByHandLabel: authoringT('drawByHandLabel'),
              addWithoutAnchorButton: authoringT('addWithoutAnchorButton'),
              pickerTitle: authoringT('pickerTitle'),
              // .raw(): interpolated client-side against live picker state, not known at
              // server-render time.
              pickerPosition: authoringT.raw('pickerPosition'),
              pickerKeyHints: authoringT('pickerKeyHints'),
              useThisButton: authoringT('useThisButton'),
              cancelPickerButton: authoringT('cancelPickerButton'),
              createFormTitle: authoringT('createFormTitle'),
              nameLabel: authoringT('nameLabel'),
              itemTypeLabel: authoringT('itemTypeLabel'),
              createButton: authoringT('createButton'),
              creating: authoringT('creating'),
              cancelButton: authoringT('cancelButton'),
              itemListTitle: authoringT('itemListTitle'),
              completenessSummary: authoringT.raw('completenessSummary'),
              anchorReady: authoringT('anchorReady'),
              anchorSuggested: authoringT('anchorSuggested'),
              anchorStale: authoringT('anchorStale'),
              anchorUnanchored: authoringT('anchorUnanchored'),
              groupReadyLabel: authoringT('groupReadyLabel'),
              groupNeedsReviewLabel: authoringT('groupNeedsReviewLabel'),
              groupUnanchoredLabel: authoringT('groupUnanchoredLabel'),
              groupLogicScopeLabel: authoringT('groupLogicScopeLabel'),
              scopeLogicTag: authoringT('scopeLogicTag'),
              selectAllLabel: authoringT('selectAllLabel'),
              clearSelectionLabel: authoringT('clearSelectionLabel'),
              // .raw(): both carry {count}, interpolated client-side against the live selection.
              bulkConfirmAnchorsButton: authoringT.raw('bulkConfirmAnchorsButton'),
              agentConfirmedTag: authoringT('agentConfirmedTag'),
              reviewNoteTag: authoringT('reviewNoteTag'),
              agentReviewNoteTitle: authoringT('agentReviewNoteTitle'),
              acknowledgeButton: authoringT('acknowledgeButton'),
              bulkAcknowledgeButton: authoringT.raw('bulkAcknowledgeButton'),
              bulkSetStatusApply: authoringT.raw('bulkSetStatusApply'),
              convertConfirmTitle: authoringT('convertConfirmTitle'),
              convertConfirmButton: authoringT('convertConfirmButton'),
              logicScopeEmptyHint: authoringT('logicScopeEmptyHint'),
              // .raw(): {count}/{items} are interpolated client-side against the live selection.
              convertToLogicButton: authoringT.raw('convertToLogicButton'),
              convertToDesignButton: authoringT.raw('convertToDesignButton'),
              convertToLogicConfirmBody: authoringT.raw('convertToLogicConfirmBody'),
              convertToDesignConfirmBody: authoringT.raw('convertToDesignConfirmBody'),
              convertConfirmAnchoredWarning: authoringT.raw('convertConfirmAnchoredWarning'),
              confirmAnchorButton: authoringT('confirmAnchorButton'),
              reAnchorButton: authoringT('reAnchorButton'),
              anchorButton: authoringT('anchorButton'),
              unanchorButton: authoringT('unanchorButton'),
              cancelAnchoringButton: authoringT('cancelAnchoringButton'),
              // .raw(): interpolated client-side against the live item being anchored, not
              // known at server-render time (same pattern as pickerPosition below).
              anchoringHint: authoringT.raw('anchoringHint'),
              deleteButton: authoringT('deleteButton'),
              emptyItemsHint: authoringT('emptyItemsHint'),
              anchoredElsewhereHint: authoringT('anchoredElsewhereHint'),
              editorTitle: authoringT('editorTitle'),
              closeEditorButton: authoringT('closeEditorButton'),
              copyLinkButton: authoringT('copyLinkButton'),
              linkCopiedButton: authoringT('linkCopiedButton'),
              copyLinkFailed: authoringT('copyLinkFailed'),
              ruleNameLongWarning: authoringT('ruleNameLongWarning'),
              // .raw(): {n}/{codes}/{code} are interpolated client-side against the saved logic.
              plainCodesBanner: authoringT.raw('plainCodesBanner'),
              plainCodesConvertButton: authoringT('plainCodesConvertButton'),
              plainCodesConverting: authoringT('plainCodesConverting'),
              plainCodeMissing: authoringT.raw('plainCodeMissing'),
              groupBasicLabel: authoringT('groupBasicLabel'),
              groupConstraintsLabel: authoringT('groupConstraintsLabel'),
              groupLogicLabel: authoringT('groupLogicLabel'),
              cancelSectionButton: authoringT('cancelSectionButton'),
              sectionLabel: authoringT('sectionLabel'),
              noSectionOption: authoringT('noSectionOption'),
              newSectionButton: authoringT('newSectionButton'),
              sectionCodeLabel: authoringT('sectionCodeLabel'),
              sectionNameLabel: authoringT('sectionNameLabel'),
              createSectionButton: authoringT('createSectionButton'),
              statusLabel: authoringT('statusLabel'),
              statusDraft: authoringT('statusDraft'),
              statusReview: authoringT('statusReview'),
              statusApproved: authoringT('statusApproved'),
              requiredLabel: authoringT('requiredLabel'),
              minLabel: authoringT('minLabel'),
              maxLabel: authoringT('maxLabel'),
              defaultLabel: authoringT('defaultLabel'),
              formatPlaceholderLabel: authoringT('formatPlaceholderLabel'),
              logicLabel: authoringT('logicLabel'),
              saveButton: authoringT('saveButton'),
              saving: authoringT('saving'),
              notWrittenHint: authoringT('notWrittenHint'),
              // .raw(): interpolated client-side against the live logic-missing-langs list,
              // same rationale as pickerPosition above.
              untranslatedHint: authoringT.raw('untranslatedHint'),
              zoomInButton: authoringT('zoomInButton'),
              zoomOutButton: authoringT('zoomOutButton'),
              fitButton: authoringT('fitButton'),
              pickerExistingTag: authoringT('pickerExistingTag'),
            }}
            sharedSpecLabels={{
              badge: sharedSpecT.raw('badge'),
              useButton: sharedSpecT('useButton'),
              editButton: sharedSpecT('editButton'),
              unlinkButton: sharedSpecT('unlinkButton'),
              pickerTitle: sharedSpecT('pickerTitle'),
              pickerSearchPlaceholder: sharedSpecT('pickerSearchPlaceholder'),
              pickerEmptyHint: sharedSpecT('pickerEmptyHint'),
              pickerUseButton: sharedSpecT('pickerUseButton'),
              linkLosesTranslationsWarning: sharedSpecT.raw('linkLosesTranslationsWarning'),
              linkLosesTranslationsConfirm: sharedSpecT('linkLosesTranslationsConfirm'),
              linkLosesTranslationsCancel: sharedSpecT('linkLosesTranslationsCancel'),
              pickerCancelButton: sharedSpecT('pickerCancelButton'),
              pickerCreateNewLabel: sharedSpecT('pickerCreateNewLabel'),
              pickerCreateNamePlaceholder: sharedSpecT('pickerCreateNamePlaceholder'),
              pickerCreateButton: sharedSpecT('pickerCreateButton'),
              pickerCreating: sharedSpecT('pickerCreating'),
              pickerLoadError: sharedSpecT('pickerLoadError'),
              pickerManageButton: sharedSpecT('pickerManageButton'),
              editDialogTitle: sharedSpecT('editDialogTitle'),
              editNameLabel: sharedSpecT('editNameLabel'),
              editImpactSummary: sharedSpecT.raw('editImpactSummary'),
              editApprovedBlockedNotice: sharedSpecT.raw('editApprovedBlockedNotice'),
              editSaveButton: sharedSpecT('editSaveButton'),
              editSaving: sharedSpecT('editSaving'),
              editUnlinkAllButton: sharedSpecT('editUnlinkAllButton'),
              editUnlinkAllSummary: sharedSpecT.raw('editUnlinkAllSummary'),
              editDeleteButton: sharedSpecT('editDeleteButton'),
              editDeleteBlockedHint: sharedSpecT.raw('editDeleteBlockedHint'),
              editDeleteConfirmPrompt: sharedSpecT('editDeleteConfirmPrompt'),
              editDeleteConfirmButton: sharedSpecT('editDeleteConfirmButton'),
              editDeleteCancelButton: sharedSpecT('editDeleteCancelButton'),
              editCloseButton: sharedSpecT('editCloseButton'),
              editLoadError: sharedSpecT('editLoadError'),
            }}
          />
        </SpecRefProvider>
      )}
    </div>
    </ScreenRealtime>
  );
}
