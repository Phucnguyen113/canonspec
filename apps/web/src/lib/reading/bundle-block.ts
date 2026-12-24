// The content half of `SpecBundle.reading` (design 2026-12-22-spec-rewrite §5.5, §5.9): one card
// per item, part and rule of the screen in display order, with its ACs and questions; what fits no
// card goes to the screen group, so nothing of the screen is left out. Links to source pieces,
// states and the counts that need them are filled by the source half (bundle-sources.ts), called
// at the end.
import 'server-only';
import { AC_CONTEXT, isHttpUrl, READING_PARTS, scrubSharedRefLabels, sourceLines, sourceUrl } from '@canonspec/shared';
import type {
  BBoxPercent,
  ItemType,
  Loc,
  LocMap,
  ReadingAc,
  ReadingCard,
  ReadingIssue,
  ReadingIssueView,
  ReadingMeta,
  ReadingQuestion,
  SpecBundleReading,
} from '@canonspec/shared';
import type { PrismaTx } from '@/lib/prisma';
import { attachSources } from './bundle-sources';
import { hasSourcePieces, newestFinishedSync } from './status';

/** A new meta each time: the source half fills each element's lists. */
const emptyMeta = (): ReadingMeta => ({ state: 'current', sources: [], added: null, changes: [], acks: [] });

const loc = (v: unknown): Loc => (v ?? {}) as Loc;

type NodeSort = { externalKey: string | null; specScope: string; badgeNumber: number; ruleNumber: number | null; bbox: unknown; designId: string | null; section: { id: string; order: number } | null };

/** Items by area then badge, the box-less last in their area; an item in no area after all of them. */
function compareItems(a: NodeSort, b: NodeSort): number {
  const order = (n: NodeSort) => n.section?.order ?? Number.MAX_SAFE_INTEGER;
  const boxless = (n: NodeSort) => (n.bbox && n.designId ? 0 : 1);
  return order(a) - order(b) || (a.section?.id ?? '').localeCompare(b.section?.id ?? '') || boxless(a) - boxless(b) || a.badgeNumber - b.badgeNumber;
}

/** The reserved parts in their order, then the other rules by rule number, then the rest by badge. */
function compareParts(a: NodeSort, b: NodeSort): number {
  const rank = (n: NodeSort): [number, number] => {
    const reserved = (READING_PARTS as readonly string[]).indexOf(n.externalKey ?? '');
    if (reserved >= 0) return [0, reserved];
    return n.ruleNumber != null ? [1, n.ruleNumber] : [2, n.badgeNumber];
  };
  const [ra, rb] = [rank(a), rank(b)];
  return ra[0] - rb[0] || ra[1] - rb[1] || a.badgeNumber - b.badgeNumber;
}

/** The code a card is known by: the spec's own ID, else the badge of an item or `BR-n` of a rule (as the viewer's logicCodeLabel). */
function cardKey(n: NodeSort): string {
  if (n.externalKey) return n.externalKey;
  if (n.specScope === 'node') return String(n.badgeNumber);
  return n.ruleNumber != null ? `BR-${n.ruleNumber}` : `BL-${n.badgeNumber}`;
}

/**
 * The block of one screen. A screen with no source pieces has none, unless `withoutSource`: then
 * it gets its cards, ACs and questions with every source field empty.
 */
export async function buildReadingContent(tx: PrismaTx, args: { screenDbId: string; onDesign: ReadonlySet<string>; withoutSource?: boolean }): Promise<SpecBundleReading | undefined> {
  const { screenDbId, onDesign, withoutSource = false } = args;
  const screen = await tx.screen.findUniqueOrThrow({ where: { id: screenDbId }, select: { projectId: true, screenId: true } });
  const { projectId, screenId } = screen;
  const sourced = await hasSourcePieces(tx, projectId, screenId);
  if (!sourced && !withoutSource) return undefined;

  const nodes = await tx.node.findMany({
    where: { screenId: screenDbId },
    include: { spec: true, section: { select: { id: true, order: true } } },
    orderBy: { badgeNumber: 'asc' },
  });
  const acs = await tx.acceptanceCriterion.findMany({
    where: { screenId: screenDbId },
    include: { targets: { select: { nodeId: true } }, waitQuestion: { select: { number: true, externalKey: true, status: true } } },
    orderBy: [{ order: 'asc' }, { number: 'asc' }],
  });
  const questions = await tx.question.findMany({ where: { projectId, screenId: screenDbId }, orderBy: { number: 'asc' } });
  const designs = await tx.design.findMany({ where: { screenId: screenDbId }, select: { id: true, externalKey: true } });
  const repoUrl = (await newestFinishedSync(tx, projectId))?.repoUrl ?? null;

  /** `Q3` for this screen's `<screenId>/Q3`, the full key for another screen's, `Q-<n>` without one. */
  const questionKey = (q: { number: number; externalKey: string | null }) =>
    q.externalKey === null ? `Q-${q.number}` : q.externalKey.startsWith(`${screenId}/`) ? q.externalKey.slice(screenId.length + 1) : q.externalKey;

  // A node a person left out of the spec is no card; what points at it falls to another target or the screen group.
  const included = nodes.filter((n) => n.include);
  const context = included.find((n) => n.specScope === 'screen' && n.externalKey === AC_CONTEXT);
  const ordered = [
    ...included.filter((n) => n.specScope === 'node').sort(compareItems),
    ...included.filter((n) => n.specScope === 'screen' && n.id !== context?.id).sort(compareParts),
  ];
  const cards: ReadingCard[] = ordered.map((n) => {
    const item = n.specScope === 'node';
    return {
      ...emptyMeta(),
      id: n.id,
      kind: item ? 'item' : 'part',
      key: cardKey(n),
      name: loc(n.itemName),
      itemType: item ? (n.itemType as ItemType) : null,
      sectionId: n.sectionId,
      nodeId: onDesign.has(n.id) ? n.id : null,
      noBoxReason: n.noBoxReason,
      ...(item && n.bbox && n.designId && n.anchorStatus !== 'confirmed' ? { unconfirmed: true as const } : {}),
      detail:
        item && n.spec
          ? {
              required: n.spec.required,
              min: n.spec.min ?? undefined,
              max: n.spec.max ?? undefined,
              default: n.spec.default ?? undefined,
              formatPlaceholder: n.spec.formatPlaceholder ?? undefined,
            }
          : null,
      description: loc(n.spec?.logic),
      facts: loc(n.spec?.facts),
      gaps: loc(n.spec?.gaps),
      acs: [],
      questions: [],
      closedQuestions: 0,
      unrewritten: [],
    };
  });
  const cardAt = new Map(cards.map((c, i) => [c.id, i]));

  const screenGroup: SpecBundleReading['screenGroup'] = { acs: [], questions: [] };
  for (const a of acs) {
    // Under the first of its targets in card order; the others are named, not given a copy.
    const [first, ...others] = a.targets.flatMap((t) => cardAt.get(t.nodeId) ?? []).sort((x, y) => x - y);
    const view: ReadingAc = {
      ...emptyMeta(),
      id: a.id,
      key: a.externalKey ?? `AC-${a.number}`,
      title: a.title,
      given: a.given,
      when: a.when,
      then: a.then,
      wait: a.waitQuestion ? { key: questionKey(a.waitQuestion), status: a.waitQuestion.status } : null,
      ...(others.length > 0 ? { alsoOn: others.map((i) => cards[i].id) } : {}),
      ...(a.status === 'suggested' ? { suggested: true as const } : {}),
    };
    (first !== undefined ? cards[first].acs : screenGroup.acs).push(view);
  }

  const cropOf = (issue: ReadingIssue, node: (typeof nodes)[number] | undefined): ReadingIssueView['crop'] => {
    if (issue.box) {
      const { designKey, x, y, w, h } = issue.box;
      const design = designs.find((d) => d.externalKey === designKey);
      if (design) return { designId: design.id, bbox: { x, y, w, h } };
    }
    return node?.designId && node.bbox ? { designId: node.designId, bbox: node.bbox as unknown as BBoxPercent } : null;
  };
  const issueView = (issue: ReadingIssue, node: (typeof nodes)[number] | undefined): ReadingIssueView => ({
    title: issue.title,
    context: issue.context,
    impact: issue.impact,
    crop: cropOf(issue, node),
    sides: issue.sides.map((s) =>
      'url' in s
        ? // The write schema takes http(s) only; a row from before it, or from around it, must not become an href.
          { label: s.label, quote: s.quote, url: isHttpUrl(s.url) ? s.url : null, where: null }
        : {
            label: s.label,
            quote: s.quote,
            url: sourceUrl({ repoUrl, commit: s.commit, path: s.path, lineStart: s.lineStart, lineEnd: s.lineEnd }),
            where: `${s.path}:${sourceLines(s.lineStart, s.lineEnd)}`,
          },
    ),
  });

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  for (const q of questions) {
    const card = q.nodeId ? cards[cardAt.get(q.nodeId) ?? -1] : undefined;
    // A card counts its closed questions; the screen group has no counter, so it keeps them listed.
    if (card && q.status === 'closed') {
      card.closedQuestions++;
      continue;
    }
    const issue = q.issue as unknown as ReadingIssue | null;
    const view: ReadingQuestion = {
      ...emptyMeta(),
      id: q.id,
      key: questionKey(q),
      status: q.status,
      priority: q.priority,
      body: loc(q.body),
      answer: loc(q.answer),
      issue: issue ? issueView(issue, q.nodeId ? nodeById.get(q.nodeId) : undefined) : null,
    };
    (card ? card.questions : screenGroup.questions).push(view);
  }

  const block: SpecBundleReading = {
    owned: false,
    source: null,
    counts: {
      acs: acs.length,
      // As runReadingChecks counts it: no wait question, or one not open.
      acsTestableNow: acs.filter((a) => a.waitQuestion?.status !== 'open').length,
      openQuestions: questions.filter((q) => q.status === 'open').length,
      stale: 0,
      notRewritten: 0,
      notShown: 0,
      acksWaitingReview: 0,
    },
    warnings: [],
    acContext: context?.spec ? loc(context.spec.logic) : null,
    cards,
    screenGroup,
    screenMeta: emptyMeta(),
    pieces: {},
  };
  return !sourced ? block : attachSources(tx, block, { projectId, screenDbId, screenId });
}

const allAcs = (r: SpecBundleReading) => [...r.cards.flatMap((c) => c.acs), ...r.screenGroup.acs];
const allQuestions = (r: SpecBundleReading) => [...r.cards.flatMap((c) => c.questions), ...r.screenGroup.questions];

/** The block's Markdown texts, for the refs builder. AC and issue texts are in the primary language. */
export function readingRefTexts(r: SpecBundleReading, primary: string): { key: string; logic: LocMap }[] {
  const join = (...locs: Loc[]): LocMap => {
    const out: Record<string, string> = {};
    for (const l of locs) {
      for (const [language, text] of Object.entries(l as Record<string, string | undefined>)) {
        if (text) out[language] = out[language] ? `${out[language]}\n\n${text}` : text;
      }
    }
    return out as LocMap;
  };
  const plain = (...texts: string[]) => ({ [primary]: texts.join('\n\n') }) as LocMap;
  return [
    ...(r.acContext ? [{ key: 'reading:acContext', logic: r.acContext as LocMap }] : []),
    ...r.cards.map((c) => ({ key: `reading:${c.id}`, logic: join(c.description, c.facts, c.gaps) })),
    ...allAcs(r).map((a) => ({ key: `reading:${a.id}`, logic: plain(a.title ?? '', a.given, a.when, a.then) })),
    ...allQuestions(r).map((q) => ({
      key: `reading:${q.id}`,
      logic: join(q.body, q.answer, ...(q.issue ? [plain(q.issue.context, q.issue.impact) as Loc] : [])),
    })),
  ];
}

/** Takes shared specs' codes and names out of the block's texts (a customer file), in place. */
export function scrubReadingRefs(r: SpecBundleReading): void {
  const locText = (l: Loc) => scrubSharedRefLabels(l as LocMap) as Loc;
  const text = (s: string) => scrubSharedRefLabels({ vi: s } as LocMap).vi ?? '';
  if (r.acContext) r.acContext = locText(r.acContext);
  for (const c of r.cards) Object.assign(c, { description: locText(c.description), facts: locText(c.facts), gaps: locText(c.gaps) });
  for (const a of allAcs(r)) Object.assign(a, { title: a.title && text(a.title), given: text(a.given), when: text(a.when), then: text(a.then) });
  for (const q of allQuestions(r)) {
    Object.assign(q, { body: locText(q.body), answer: locText(q.answer) });
    if (q.issue) Object.assign(q.issue, { title: text(q.issue.title), context: text(q.issue.context), impact: text(q.issue.impact) });
  }
}
