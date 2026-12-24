import { hasLocale } from 'next-intl';
import {
  specLanguageLabel,
  isExportedLogicItem,
  isExportedNodeItem,
  buildSpecBundleRefs,
  scrubSharedRefLabels,
  type BundleRefsOptions,
  type LocMap,
} from '@canonspec/shared';
import { routing } from '@/i18n/routing';
import type { ItemType, Loc, BBoxPercent, SpecBundle, SpecDesign, SpecDetail, SpecLogicItem, SpecNode, SpecSection } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';
import { withBasePath } from '@/lib/base-path';
import { toExportInclusionInput } from '@/lib/export/export-inclusion-input';
import { buildReadingContent, readingRefTexts, scrubReadingRefs } from '@/lib/reading/bundle-block';
import { TX_TIMEOUT_MS } from '@/lib/reading/tx-timeout';

type BuildBundleOptions = {
  lang: SpecBundle['lang'];
  mode?: SpecBundle['mode'];
  // Tham chiếu spec. The caller owns the graph (the project export builds it once for every
  // screen) and the audience: /view is 'team', every exported file is 'customer'.
  refs?: BundleRefsOptions;
  // Adds `SpecBundle.reading`. 'view' (the view page): every screen gets it, a failure is logged
  // and the page shows Table without it, and a busy pool is not waited on for long. 'export' (the
  // dev/QA copy): only a screen with a source layer, and a failure rejects -- the person asked
  // for that file.
  reading?: 'view' | 'export';
};

// How long the view page waits for a connection before it shows the screen without the block.
const VIEW_MAX_WAIT_MS = 5_000;

async function buildReading(screenDbId: string, onDesign: ReadonlySet<string>, use: 'view' | 'export') {
  const build = () =>
    prisma.$transaction((tx) => buildReadingContent(tx, { screenDbId, onDesign, withoutSource: use === 'view' }), {
      timeout: TX_TIMEOUT_MS,
      maxWait: use === 'view' ? VIEW_MAX_WAIT_MS : TX_TIMEOUT_MS,
    });
  if (use === 'export') return build();
  try {
    return await build();
  } catch (error) {
    // The screen id, the error's kind and where it was thrown; not the message, which may quote
    // spec or source text.
    const where = error instanceof Error ? (error.stack ?? '').split('\n').slice(1).join('\n') : '';
    console.error(`[view] reading block of screen ${screenDbId} failed (${error instanceof Error ? error.name : typeof error}); shown without it\n${where}`);
    return undefined;
  }
}

// Moved to packages/shared/export-inclusion.ts; re-exported so existing imports keep working.
export { PUBLISHED_STATUSES } from '@canonspec/shared';

// Skeleton per phase-02 -- maps the current hand-authored data model onto the frozen
// SpecBundle contract. Curation-time provenance fields (figmaName/nestedInId/textContent),
// populated by Phase 3's Figma import, are deliberately never mapped into SpecNode here --
// they're for the curate UI only and aren't part of the frozen contract (see schema.prisma's
// Node model comment). Full completion (unspecced-node handling, sorting/filtering rules)
// lands in Phase 5.
export async function buildBundle(
  screenId: string,
  { lang, mode = 'explore', refs, reading: withReading }: BuildBundleOptions,
): Promise<SpecBundle> {
  const screen = await prisma.screen.findUniqueOrThrow({
    where: { id: screenId },
    include: {
      project: { select: { languages: true, primaryLanguage: true } },
      sections: { orderBy: { order: 'asc' } },
      nodes: { include: { spec: true }, orderBy: { badgeNumber: 'asc' } },
      designs: { orderBy: { order: 'asc' } },
    },
  });

  // Multi-design pivot (P4): every design on the screen goes into the bundle, not just the
  // primary one -- the viewer needs all of them to render modal/error/tooltip cases. A screen
  // with none still gets a bundle (`designs: []`): spec items often exist before any design, and
  // its business logic reads fine without one.
  const designs: SpecDesign[] = screen.designs.map((design) => ({
    id: design.id,
    label: design.label,
    imageUrl: withBasePath(design.backgroundImage),
    width: design.width,
    height: design.height,
    order: design.order,
  }));

  // Scrubbed BEFORE anything else reads it, so the refs builder below and the JSON a customer
  // can View Source are the same text.
  const prepareLogic = (logic: Loc): Loc => (refs?.audience === 'customer' ? (scrubSharedRefLabels(logic as LocMap) as Loc) : logic);

  const sections: SpecSection[] = screen.sections.map((section) => ({
    id: section.id,
    code: section.code,
    name: section.name as unknown as Loc,
    order: section.order,
  }));

  // Excluded (include=false), unanchored (bbox/designId null), and not-yet-confirmed
  // (anchorStatus 'suggested', from Excel auto-match) items never reach the viewer:
  // SpecBundle.nodes has a frozen, non-nullable bbox+designId, and a caller must actively
  // confirm an auto-match (Ready/Needs review/Unanchored board, see authoring-board.tsx)
  // before it's trusted enough to show an end user -- a wrong auto-anchor must never leak
  // into a shipped artifact just because the import ran.
  // Type predicate (not a plain boolean filter) so `.map()` below gets real narrowing on
  // bbox/designId from `.filter()` -- no `!` assertion whose safety would otherwise live
  // entirely in this separate, earlier callback (same class of issue fixed in spec-items.ts).
  type AnchoredNode = (typeof screen.nodes)[number] & {
    bbox: NonNullable<(typeof screen.nodes)[number]['bbox']>;
    designId: string;
  };
  const nodes: SpecNode[] = screen.nodes
    .filter((node): node is AnchoredNode => isExportedNodeItem(toExportInclusionInput(node)))
    .map((node) => ({
      id: node.id,
      bbox: node.bbox as unknown as BBoxPercent,
      designId: node.designId,
      zOrder: node.zOrder,
      badge: node.badgeNumber,
      externalKey: node.externalKey ?? undefined,
      itemType: node.itemType as ItemType,
      name: node.itemName as unknown as Loc,
      sectionId: node.sectionId ?? undefined,
      figmaNodeId: node.figmaNodeId ?? undefined,
    }));

  // Business-logic items: a spec about the whole screen with nothing on the design to point
  // at. They cannot use the anchor filter above (they have no anchor to confirm), so `status`
  // off 'draft' is their equivalent human-review gate -- see SpecBundle.logic's contract note
  // for why that gate has to exist at all. An item with no Spec row is dropped: a rule with no
  // text would ship as a bare name.
  const logicItems: SpecLogicItem[] = screen.nodes
    .filter((node) => isExportedLogicItem(toExportInclusionInput(node)))
    .map((node) => ({
      id: node.id,
      badge: node.badgeNumber,
      ...(node.ruleNumber != null ? { ruleNumber: node.ruleNumber } : {}),
      ...(node.externalKey ? { externalKey: node.externalKey } : {}),
      name: node.itemName as unknown as Loc,
      logic: prepareLogic(node.spec!.logic as unknown as Loc),
    }));

  // Node ids ONLY. A business-logic item carries its text on SpecLogicItem.logic and nothing
  // reads specs[logicId] -- adding one here would ship the required/min/max/formatPlaceholder
  // values a converted item still holds in its Spec row, invisibly, into a file the customer
  // can read with View Source. That is the leak SpecLogicItem exists to avoid.
  const includedNodeIds = new Set(nodes.map((node) => node.id));
  const specs: Record<string, SpecDetail> = {};
  for (const node of screen.nodes) {
    if (!node.spec || !includedNodeIds.has(node.id)) continue;
    specs[node.id] = {
      required: node.spec.required,
      min: node.spec.min ?? undefined,
      max: node.spec.max ?? undefined,
      default: node.spec.default ?? undefined,
      formatPlaceholder: node.spec.formatPlaceholder ?? undefined,
      logic: prepareLogic(node.spec.logic as unknown as Loc),
    };
  }

  const reading = withReading ? await buildReading(screen.id, includedNodeIds, withReading) : undefined;
  if (reading && refs?.audience === 'customer') scrubReadingRefs(reading);

  const bundleRefs = refs
    ? buildSpecBundleRefs({
        ...refs,
        screenId: screen.id,
        texts: [
          ...Object.entries(specs).map(([id, spec]) => ({ key: `node:${id}`, logic: spec.logic as LocMap })),
          ...logicItems.map((item) => ({ key: `node:${item.id}`, logic: item.logic as LocMap })),
          ...(reading ? readingRefTexts(reading, screen.project.primaryLanguage) : []),
        ],
        bundleNodeIds: [...nodes.map((n) => n.id), ...logicItems.map((item) => item.id)],
      })
    : undefined;

  return {
    screen: {
      id: screen.id,
      name: screen.name,
      // figmaFileKey dropped from screen-level meta (multi-design pivot) -- that's
      // per-design info now (SpecDesign doesn't carry it either; YAGNI until a real
      // traceability need shows up, per plan.md).
      meta: { screenId: screen.screenId },
    },
    designs,
    sections,
    nodes,
    specs,
    // Omitted, not an empty array, when there is nothing to show -- the viewer keys "render no
    // panel at all" off the field's absence, so an empty array would put an empty box in every
    // export of every screen that has no business logic.
    ...(logicItems.length > 0 ? { logic: logicItems } : {}),
    ...(bundleRefs ? { refs: bundleRefs } : {}),
    ...(reading ? { reading } : {}),
    // Labels copied in at build time, not referenced: the exported HTML is a closed file, and
    // one already sent to a customer must not change its wording because a constant in this
    // repository later did.
    languages: screen.project.languages.map((code) => ({ code, label: specLanguageLabel(code) })),
    // The requested language if the project writes in it, otherwise its primary. A UI locale
    // reaching here is a coincidence of the route shape, not a statement about content -- and a
    // project that does not write English has no business opening on it.
    lang: screen.project.languages.includes(lang) ? lang : screen.project.primaryLanguage,
    // The requested locale is the app's, so it is the right answer for chrome and the wrong one
    // for content -- `lang` above resolves the content half against the project.
    chrome: hasLocale(routing.locales, lang) ? lang : routing.defaultLocale,
    mode,
    showCodesDefault: refs?.audience === 'team',
  };
}
