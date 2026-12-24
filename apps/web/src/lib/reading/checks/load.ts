// One read of a screen (or of the project parts) into the `ReadingModel` the pure checks run on
// (design 2026-12-22-spec-rewrite §5.7). Runs inside the caller's transaction, so a write sees its
// own rows.
import 'server-only';
import type { ReadingIssue } from '@canonspec/shared';
import type { PrismaTx } from '@/lib/prisma';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import { isOwningLink, type ReadingStatus } from '../status';
import type { ModelAc, ModelElement, ModelItem, ModelQuestion, ReadingModel, ReadingText } from './types';

const linkSelect = { select: { mode: true, note: true, piece: { select: { key: true } } } } as const;
type Link = { mode: string; note: string | null; piece: { key: string } | null };

/** Ownership and the pieces the `rewritten` links name. */
function linked(links: Link[]): Pick<ModelElement, 'owned' | 'rewritten'> {
  return { owned: links.some(isOwningLink), rewritten: links.filter((l) => l.mode === 'rewritten' && l.piece).map((l) => l.piece!.key) };
}
const textOf = (loc: unknown, primary: string): string => {
  const v = (loc as Record<string, unknown> | null)?.[primary];
  return typeof v === 'string' ? v : '';
};
const texts = (pairs: [string, string][]): ReadingText[] => pairs.filter(([, t]) => t.trim()).map(([field, text]) => ({ field, text }));
const questionKey = (externalKey: string | null, number: number) => externalKey?.replace(/^.*\//, '') ?? `Q-${number}`;

const sharedLoad = async (tx: PrismaTx, projectId: string) =>
  Promise.all([
    primaryLanguageFor(tx, { projectId }),
    tx.screen.findMany({ where: { projectId }, select: { screenId: true, name: true }, orderBy: { screenId: 'asc' } }),
  ]);

const piecesInFile = async (tx: PrismaTx, projectId: string, scope: string) =>
  (await tx.sourcePiece.findMany({ where: { projectId, scope, removedInSyncId: null }, select: { key: true } })).map((p) => p.key);

/** The screen's model. `status`: its reading status (the caller has read it). */
export async function loadScreenModel(tx: PrismaTx, args: { projectId: string; screenDbId: string; screenId: string; status: ReadingStatus }): Promise<ReadingModel> {
  const { projectId, screenDbId, screenId, status } = args;
  const [[primary, screens], pieces, nodes, acs, questions] = await Promise.all([
    sharedLoad(tx, projectId),
    piecesInFile(tx, projectId, screenId),
    tx.node.findMany({
      where: { screenId: screenDbId, externalKey: { not: null } },
      select: {
        externalKey: true,
        specScope: true,
        bbox: true,
        noBoxReason: true,
        spec: { select: { logic: true, facts: true, gaps: true } },
        sourceLinks: linkSelect,
      },
      orderBy: [{ specScope: 'asc' }, { zOrder: 'asc' }],
    }),
    tx.acceptanceCriterion.findMany({
      where: { screenId: screenDbId },
      select: {
        externalKey: true,
        number: true,
        title: true,
        given: true,
        when: true,
        then: true,
        section: { select: { code: true } },
        targets: { select: { node: { select: { id: true, externalKey: true, section: { select: { code: true } } } } } },
        waitQuestion: { select: { externalKey: true, number: true, status: true } },
        sourceLinks: linkSelect,
      },
      orderBy: { order: 'asc' },
    }),
    tx.question.findMany({
      where: { screenId: screenDbId },
      select: { externalKey: true, number: true, body: true, issue: true, sourceLinks: linkSelect },
      orderBy: { number: 'asc' },
    }),
  ]);

  const items: ModelItem[] = [];
  const parts: ModelElement[] = [];
  for (const n of nodes) {
    const logic = textOf(n.spec?.logic, primary);
    if (n.specScope === 'screen') {
      parts.push({ key: n.externalKey!, ...linked(n.sourceLinks), texts: texts([['logic', logic]]) });
      continue;
    }
    const gaps = textOf(n.spec?.gaps, primary);
    items.push({
      key: n.externalKey!,
      ...linked(n.sourceLinks),
      texts: texts([
        ['logic', logic],
        ['facts', textOf(n.spec?.facts, primary)],
        ['gaps', gaps],
      ]),
      box: n.bbox !== null,
      noBoxReason: n.noBoxReason,
      gaps,
    });
  }

  const modelAcs: ModelAc[] = acs.map((a) => ({
    key: a.externalKey ?? `AC-${a.number}`,
    ...linked(a.sourceLinks),
    texts: texts([
      ['title', a.title ?? ''],
      ['given', a.given],
      ['when', a.when],
      ['then', a.then],
    ]),
    section: a.section?.code ?? null,
    targets: a.targets.map((t) => ({ key: t.node.externalKey ?? t.node.id, section: t.node.section?.code ?? null })),
    wait: a.waitQuestion && { key: questionKey(a.waitQuestion.externalKey, a.waitQuestion.number), status: a.waitQuestion.status },
  }));

  // The issue sides' piece texts at their hashes: a screen piece first, then a project one (as the write resolved them).
  const issues = questions.map((q) => (q.issue as ReadingIssue | null) ?? null);
  const sides = issues.flatMap((i) => (i?.sides ?? []).flatMap((s) => ('piece' in s ? [s] : [])));
  const revisionText = await sideTexts(tx, projectId, screenId, sides);

  const modelQuestions: ModelQuestion[] = questions.map((q, i) => {
    const issue = issues[i];
    return {
      key: questionKey(q.externalKey, q.number),
      ...linked(q.sourceLinks),
      texts: texts([
        ['body', textOf(q.body, primary)],
        ['issue.title', issue?.title ?? ''],
        ['issue.context', issue?.context ?? ''],
        ['issue.impact', issue?.impact ?? ''],
      ]),
      sides: (issue?.sides ?? []).flatMap((s) =>
        'piece' in s ? [{ label: s.label, piece: s.piece, hash: s.hash, quote: s.quote, text: revisionText(s.piece, s.hash) }] : [],
      ),
    };
  });

  return {
    scope: screenId,
    owned: status.owned,
    notShown: status.notShown,
    notRewritten: status.notRewritten,
    pieces,
    screens: screens.map((s) => ({ id: s.screenId, name: s.name })),
    items,
    parts,
    acs: modelAcs,
    questions: modelQuestions,
    others: [],
  };
}

/** `(piece, hash) → text`: the piece's revision with that hash (the screen's piece before the project's), or its current text at that hash. */
async function sideTexts(tx: PrismaTx, projectId: string, screenId: string, sides: { piece: string; hash: string }[]) {
  if (!sides.length) return () => null;
  const rows = await tx.sourcePiece.findMany({
    where: { projectId, scope: { in: [screenId, ''] }, key: { in: [...new Set(sides.map((s) => s.piece))] } },
    select: {
      key: true,
      scope: true,
      text: true,
      hash: true,
      revisions: { where: { hash: { in: [...new Set(sides.map((s) => s.hash))] } }, select: { hash: true, text: true } },
    },
  });
  const byKey = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!byKey.has(r.key) || r.scope === screenId) byKey.set(r.key, r);
  return (piece: string, hash: string): string | null => {
    const r = byKey.get(piece);
    if (!r) return null;
    return r.revisions.find((v) => v.hash === hash && v.text !== null)?.text ?? (r.hash === hash ? r.text : null);
  };
}

/** The project parts' model: shared specs, overview, actors and flows (their text and coverage). */
export async function loadProjectModel(tx: PrismaTx, args: { projectId: string; status: ReadingStatus }): Promise<ReadingModel> {
  const { projectId, status } = args;
  const [[primary, screens], pieces, shared, overview, flows] = await Promise.all([
    sharedLoad(tx, projectId),
    piecesInFile(tx, projectId, ''),
    tx.sharedSpec.findMany({ where: { projectId }, select: { code: true, externalKey: true, logic: true, sourceLinks: linkSelect }, orderBy: { code: 'asc' } }),
    tx.projectOverview.findUnique({
      where: { projectId },
      select: {
        body: true,
        sourceLinks: linkSelect,
        actors: { select: { externalKey: true, name: true, description: true, sourceLinks: linkSelect }, orderBy: { order: 'asc' } },
      },
    }),
    tx.flow.findMany({
      where: { projectId },
      select: { code: true, externalKey: true, purpose: true, steps: { select: { note: true }, orderBy: { order: 'asc' } }, sourceLinks: linkSelect },
      orderBy: { order: 'asc' },
    }),
  ]);
  const others: ReadingModel['others'] = [
    ...shared.map((s) => ({ kind: 'shared', key: s.externalKey ?? s.code, ...linked(s.sourceLinks), texts: texts([['logic', textOf(s.logic, primary)]]) })),
    ...(overview ? [{ kind: 'overview', key: 'overview', ...linked(overview.sourceLinks), texts: texts([['body', textOf(overview.body, primary)]]) }] : []),
    ...(overview?.actors ?? []).map((a) => ({
      kind: 'actor',
      key: a.externalKey ?? textOf(a.name, primary),
      ...linked(a.sourceLinks),
      texts: texts([['description', textOf(a.description, primary)]]),
    })),
    ...flows.map((f) => ({
      kind: 'flow',
      key: f.externalKey ?? f.code,
      ...linked(f.sourceLinks),
      texts: texts([['purpose', textOf(f.purpose, primary)], ...f.steps.map((s, i): [string, string] => [`steps[${i}].note`, textOf(s.note, primary)])]),
    })),
  ];
  return {
    scope: '',
    owned: status.owned,
    notShown: status.notShown,
    notRewritten: status.notRewritten,
    pieces,
    screens: screens.map((s) => ({ id: s.screenId, name: s.name })),
    items: [],
    parts: [],
    acs: [],
    questions: [],
    others,
  };
}
