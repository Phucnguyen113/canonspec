// Q&A with the client (質問管理表). The pure-ish core under the MCP tools, the server actions and
// the Excel import: callers authorize first (project role editor for writes), the core validates
// targets and moves the status. Errors are QuestionError with a message safe to show anyone who
// may read the project.
//
// Status: open -> answered (an answer was recorded) -> closed (the team decided what to do with
// it). Recording an answer on a closed question keeps it closed; reopening sends it to answered
// when it has an answer, otherwise to open.
import 'server-only';
import { Prisma } from '@/generated/prisma/client';
import { itemCodeLabel, locTextOrAny, mergeLoc, type LocMap, type ReadingIssue } from '@canonspec/shared';
import { prisma } from '@/lib/prisma';

export const QUESTION_STATUSES = ['open', 'answered', 'closed'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];
export const QUESTION_PRIORITIES = ['high', 'normal', 'low'] as const;
export type QuestionPriority = (typeof QUESTION_PRIORITIES)[number];
export const QUESTION_BATCH_MAX = 50;
const TEXT_MAX = 8000;

export class QuestionError extends Error {}

export const questionCode = (number: number) => `Q-${number}`;

// What to show: an imported question's whole key (`sc0101/Q13`: the file's `Q13` is per screen, so
// the bare form repeats across screens and would not name one question), else `Q-n`. The shown
// code is what findQuestionIdByCode takes back, and what the Excel Q&A sheet shows and reads back.
export function questionCodeLabel(q: { number: number; externalKey?: string | null }): string {
  return q.externalKey ? q.externalKey : questionCode(q.number);
}

/** What a tool accepts as a question code: `Q-3`, `Q3`, or an imported question's key `sc0101/Q13`. */
export const QUESTION_CODE_PATTERN = /^(?:[^\s/]{1,200}\/)?Q-?\d+$/i;

/**
 * Finds a question by the code people see (I3), among `rows` (every question of one project).
 * Keys first: a full key (`sc0101/Q13`, any case) names one imported question; a bare `Qn`
 * matches an imported question whose key ends in `/Qn` when exactly one does (several -> refused,
 * naming them). Then numbers, only among questions made in Canonspec: an imported question's
 * number is never shown, so `Q-13` must not land on it. The error says which code to use.
 */
export function resolveQuestionCode(
  rows: readonly { id: string; number: number; externalKey: string | null }[],
  rawCode: string,
): { id: string } | { error: string } {
  const code = rawCode.trim();
  const shown = code.toUpperCase();
  const lower = code.toLowerCase();
  const keyed = rows.filter((q) => q.externalKey);
  if (code.includes('/')) {
    const hit = keyed.find((q) => q.externalKey!.toLowerCase() === lower);
    return hit ? { id: hit.id } : { error: `unknown question ${code}` };
  }
  if (/^Q\d+$/i.test(code)) {
    const hits = keyed.filter((q) => {
      const k = q.externalKey!.toLowerCase();
      return k === lower || k.endsWith(`/${lower}`);
    });
    if (hits.length === 1) return { id: hits[0].id };
    if (hits.length > 1) {
      return { error: `${shown} is on several screens (${hits.map((q) => q.externalKey).join(', ')}); give the full code, e.g. "${hits[0].externalKey}"` };
    }
  }
  const number = parseQuestionCode(code);
  if (number === null) return { error: `unknown question ${code}` };
  const q = rows.find((r) => r.number === number);
  if (q && !q.externalKey) return { id: q.id };
  if (q?.externalKey) return { error: `unknown question ${shown}: that number belongs to an imported question, whose code is "${q.externalKey}"` };
  return { error: `unknown question ${shown}` };
}

/** resolveQuestionCode over the project's questions; throws QuestionError with its message. */
export async function findQuestionIdByCode(projectId: string, rawCode: string): Promise<string> {
  const rows = await prisma.question.findMany({ where: { projectId }, select: { id: true, number: true, externalKey: true } });
  const r = resolveQuestionCode(rows, rawCode);
  if ('error' in r) throw new QuestionError(r.error);
  return r.id;
}

export function parseQuestionCode(code: string): number | null {
  const m = /^\s*Q-?(\d+)\s*$/i.exec(code);
  return m ? Number(m[1]) : null;
}

export interface QuestionAuthor {
  actorId: string;
  via: 'ui' | 'agent';
}

export interface NewQuestion {
  body: LocMap;
  screenId?: string | null;
  nodeId?: string | null;
  priority?: QuestionPriority;
}

export interface QuestionView {
  id: string;
  code: string;
  number: number;
  status: QuestionStatus;
  priority: QuestionPriority;
  body: LocMap;
  answer: LocMap;
  answeredBy: string | null;
  answeredAt: Date | null;
  resolution: string | null;
  /** Set on a spec issue found while rewriting. */
  issue: ReadingIssue | null;
  screen: { id: string; code: string; name: string } | null;
  item: { id: string; code: string; name: LocMap } | null;
  changeRequest: { id: string; number: number } | null;
  createdVia: string;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const VIEW_SELECT = {
  id: true,
  number: true,
  externalKey: true,
  status: true,
  priority: true,
  body: true,
  answer: true,
  answeredBy: true,
  answeredAt: true,
  resolution: true,
  issue: true,
  createdVia: true,
  createdAt: true,
  updatedAt: true,
  createdBy: { select: { name: true, githubLogin: true } },
  screen: { select: { id: true, screenId: true, name: true } },
  node: { select: { id: true, specScope: true, badgeNumber: true, ruleNumber: true, externalKey: true, itemName: true } },
  changeRequest: { select: { id: true, number: true } },
} satisfies Prisma.QuestionSelect;

type Row = Prisma.QuestionGetPayload<{ select: typeof VIEW_SELECT }>;

function toView(row: Row): QuestionView {
  return {
    id: row.id,
    code: questionCodeLabel(row),
    number: row.number,
    status: row.status as QuestionStatus,
    priority: row.priority as QuestionPriority,
    body: (row.body ?? {}) as LocMap,
    answer: (row.answer ?? {}) as LocMap,
    answeredBy: row.answeredBy,
    answeredAt: row.answeredAt,
    resolution: row.resolution,
    issue: (row.issue ?? null) as unknown as ReadingIssue | null,
    screen: row.screen ? { id: row.screen.id, code: row.screen.screenId, name: row.screen.name } : null,
    item: row.node
      ? {
          id: row.node.id,
          code: itemCodeLabel({ specScope: row.node.specScope, badge: row.node.badgeNumber, ruleNumber: row.node.ruleNumber, externalKey: row.node.externalKey }),
          name: (row.node.itemName ?? {}) as LocMap,
        }
      : null,
    changeRequest: row.changeRequest,
    createdVia: row.createdVia,
    createdByName: row.createdBy?.name ?? row.createdBy?.githubLogin ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function cleanLoc(loc: LocMap | undefined, languages: string[], field: string): LocMap {
  const out: LocMap = {};
  for (const [lang, text] of Object.entries(loc ?? {})) {
    if (!languages.includes(lang)) throw new QuestionError(`${field}: "${lang}" is not one of this project's languages (${languages.join(', ')}).`);
    if (typeof text !== 'string') continue;
    if (text.length > TEXT_MAX) throw new QuestionError(`${field}: at most ${TEXT_MAX} characters per language.`);
    if (text.trim()) out[lang] = text.trim();
  }
  return out;
}

async function projectLanguages(projectId: string): Promise<{ languages: string[]; primaryLanguage: string }> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { languages: true, primaryLanguage: true } });
  if (!project) throw new QuestionError('unknown project id');
  return project;
}

/** Resolves a question's target inside the project: an item implies its screen; a screen alone is fine; none = project-wide. */
async function resolveTarget(projectId: string, screenId?: string | null, nodeId?: string | null): Promise<{ screenId: string | null; nodeId: string | null }> {
  if (nodeId) {
    const node = await prisma.node.findUnique({ where: { id: nodeId }, select: { screenId: true, screen: { select: { projectId: true } } } });
    if (!node || node.screen.projectId !== projectId) throw new QuestionError('nodeId is not an item of this project.');
    if (screenId && screenId !== node.screenId) throw new QuestionError('nodeId is not on the screen given as screenId.');
    return { screenId: node.screenId, nodeId };
  }
  if (screenId) {
    const screen = await prisma.screen.findUnique({ where: { id: screenId }, select: { projectId: true } });
    if (!screen || screen.projectId !== projectId) throw new QuestionError('screenId is not a screen of this project.');
    return { screenId, nodeId: null };
  }
  return { screenId: null, nodeId: null };
}

export async function createQuestionsCore(author: QuestionAuthor, projectId: string, items: NewQuestion[]): Promise<QuestionView[]> {
  if (items.length === 0) throw new QuestionError('Nothing to create.');
  if (items.length > QUESTION_BATCH_MAX) throw new QuestionError(`At most ${QUESTION_BATCH_MAX} questions per call. Nothing was written.`);
  const { languages } = await projectLanguages(projectId);
  const prepared: { body: LocMap; priority: QuestionPriority; screenId: string | null; nodeId: string | null }[] = [];
  for (const [i, item] of items.entries()) {
    const at = items.length > 1 ? `items[${i}]: ` : '';
    try {
      const body = cleanLoc(item.body, languages, 'body');
      if (Object.keys(body).length === 0) throw new QuestionError('body needs the question in at least one language.');
      if (item.priority && !QUESTION_PRIORITIES.includes(item.priority)) throw new QuestionError('priority must be high, normal or low.');
      prepared.push({ body, priority: item.priority ?? 'normal', ...(await resolveTarget(projectId, item.screenId, item.nodeId)) });
    } catch (e) {
      if (e instanceof QuestionError) throw new QuestionError(`${at}${e.message}${items.length > 1 ? ' Nothing was written.' : ''}`);
      throw e;
    }
  }
  const ids = await prisma.$transaction(async (tx) => {
    // Serializes numbering per project without touching the Project row other cores lock.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`question:${projectId}`}))`;
    const top = await tx.question.aggregate({ where: { projectId }, _max: { number: true } });
    let next = (top._max.number ?? 0) + 1;
    const created: string[] = [];
    for (const p of prepared) {
      const row = await tx.question.create({
        data: {
          projectId,
          number: next++,
          screenId: p.screenId,
          nodeId: p.nodeId,
          body: p.body as Prisma.InputJsonValue,
          priority: p.priority,
          createdById: author.actorId,
          createdVia: author.via,
        },
        select: { id: true },
      });
      created.push(row.id);
    }
    return created;
  });
  const rows = await prisma.question.findMany({ where: { id: { in: ids } }, select: VIEW_SELECT, orderBy: { number: 'asc' } });
  return rows.map(toView);
}

export interface QuestionFilter {
  status?: QuestionStatus;
  screenId?: string;
  nodeId?: string;
}

export async function listQuestionsCore(projectId: string, filter: QuestionFilter = {}): Promise<QuestionView[]> {
  const rows = await prisma.question.findMany({
    where: {
      projectId,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.screenId ? { screenId: filter.screenId } : {}),
      ...(filter.nodeId ? { nodeId: filter.nodeId } : {}),
    },
    select: VIEW_SELECT,
    orderBy: { number: 'asc' },
  });
  return rows.map(toView);
}

/** The question by id, checked to belong to the project the caller was authorized for. */
async function loadOwned(projectId: string, questionId: string) {
  const row = await prisma.question.findUnique({ where: { id: questionId }, select: { id: true, projectId: true, status: true, answer: true, resolution: true } });
  if (!row || row.projectId !== projectId) throw new QuestionError('unknown question id');
  return row;
}

export async function getQuestionProjectId(questionId: string): Promise<string | null> {
  const row = await prisma.question.findUnique({ where: { id: questionId }, select: { projectId: true } });
  return row?.projectId ?? null;
}

export interface AnswerInput {
  answer: LocMap;
  answeredBy?: string | null;
  answeredAt?: Date | null;
}

/** Records (or corrects) the client's answer, merged per language. open -> answered; a closed question stays closed. */
export async function answerQuestionCore(projectId: string, questionId: string, input: AnswerInput): Promise<QuestionView> {
  const { languages } = await projectLanguages(projectId);
  const row = await loadOwned(projectId, questionId);
  const answer = cleanLoc(input.answer, languages, 'answer');
  if (Object.keys(answer).length === 0) throw new QuestionError('answer needs text in at least one language.');
  const updated = await prisma.question.update({
    where: { id: row.id },
    data: {
      answer: mergeLoc(row.answer as LocMap, answer) as Prisma.InputJsonValue,
      answeredBy: input.answeredBy?.trim() || null,
      answeredAt: input.answeredAt ?? new Date(),
      status: row.status === 'closed' ? 'closed' : 'answered',
    },
    select: VIEW_SELECT,
  });
  return toView(updated);
}

export interface StatusInput {
  status: 'open' | 'closed';
  resolution?: string | null;
  changeRequestId?: string | null;
}

/** Closes a question (with what was done about it) or reopens it. Closing needs a resolution, given
 * now or kept from an earlier close: a closed question with no note of what became of the answer is
 * exactly the gap the Q&A log exists to close ("which spec change did Q-7 lead to?"). */
export async function setQuestionStatusCore(projectId: string, questionId: string, input: StatusInput): Promise<QuestionView> {
  const row = await loadOwned(projectId, questionId);
  if (input.status === 'closed' && !input.resolution?.trim() && !row.resolution?.trim()) {
    throw new QuestionError(
      'Closing a question needs a resolution: what was done with the answer (e.g. "#3 max updated to 500,000 (AC-4)", "no spec change: confirms #3", "withdrawn: same as Q-2").',
    );
  }
  if (input.changeRequestId) {
    const cr = await prisma.changeRequest.findUnique({ where: { id: input.changeRequestId }, select: { projectId: true } });
    if (!cr || cr.projectId !== projectId) throw new QuestionError('changeRequestId is not a change request of this project.');
  }
  const hasAnswer = Object.values((row.answer ?? {}) as LocMap).some((t) => t?.trim());
  const status = input.status === 'closed' ? 'closed' : hasAnswer ? 'answered' : 'open';
  const updated = await prisma.question.update({
    where: { id: row.id },
    data: {
      status,
      ...(input.resolution !== undefined ? { resolution: input.resolution?.trim() || null } : {}),
      ...(input.changeRequestId !== undefined ? { changeRequestId: input.changeRequestId } : {}),
    },
    select: VIEW_SELECT,
  });
  return toView(updated);
}

export interface QuestionPatch {
  body?: LocMap;
  priority?: QuestionPriority;
}

export async function updateQuestionCore(projectId: string, questionId: string, patch: QuestionPatch): Promise<QuestionView> {
  const { languages } = await projectLanguages(projectId);
  const row = await prisma.question.findUnique({ where: { id: questionId }, select: { projectId: true, body: true } });
  if (!row || row.projectId !== projectId) throw new QuestionError('unknown question id');
  if (patch.priority && !QUESTION_PRIORITIES.includes(patch.priority)) throw new QuestionError('priority must be high, normal or low.');
  const body = patch.body ? mergeLoc(row.body as LocMap, cleanLoc(patch.body, languages, 'body')) : undefined;
  const updated = await prisma.question.update({
    where: { id: questionId },
    data: { ...(body ? { body: body as Prisma.InputJsonValue } : {}), ...(patch.priority ? { priority: patch.priority } : {}) },
    select: VIEW_SELECT,
  });
  return toView(updated);
}

/** The questions on a screen a spec read must mention, one line each:
 * `open` = waiting for the client ("Q-3 (#2 金額): 上限は税込？"), not decided yet;
 * `answered` = the client answered and the team has not applied it yet ("Q-4 (#5 承認者): 誰が？ → 課長"),
 * so the spec may still say the old thing. */
export async function screenQuestionLines(screenId: string, language: string): Promise<{ open: string[]; answered: string[] }> {
  const rows = await prisma.question.findMany({
    where: { screenId, status: { in: ['open', 'answered'] } },
    select: VIEW_SELECT,
    orderBy: { number: 'asc' },
  });
  const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
  const line = (q: QuestionView) => {
    const target = q.item ? ` (${q.item.code} ${locTextOrAny(q.item.name, language)})` : '';
    return `${q.code}${target}: ${oneLine(locTextOrAny(q.body, language))}`;
  };
  const views = rows.map(toView);
  return {
    open: views.filter((q) => q.status === 'open').map(line),
    answered: views.filter((q) => q.status === 'answered').map((q) => `${line(q)} → ${oneLine(locTextOrAny(q.answer, language))}`),
  };
}

/** One line per open question for a screen's spec read: "Q-3 (#2 金額): 上限は税込？". */
export async function openQuestionLines(screenId: string, language: string): Promise<string[]> {
  return (await screenQuestionLines(screenId, language)).open;
}
