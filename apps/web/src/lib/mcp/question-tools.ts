// Q&A MCP tools (2026-11-20-offshore-pivot-design, part 2). The agent's job here is the one that
// pays off for an offshore team: while it writes or reads the spec it lists what is unclear as
// questions for the client instead of guessing, records the client's answers, and closes each
// question once the spec says what the answer decided. Reads need any project role; writes need
// editor.
import 'server-only';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { locTextOrAny, type LocMap } from '@canonspec/shared';
import type { SessionUser } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { idSchema } from '@/lib/mcp/write-schemas';
import {
  answerQuestionCore,
  createQuestionsCore,
  findQuestionIdByCode,
  listQuestionsCore,
  QUESTION_BATCH_MAX,
  QUESTION_CODE_PATTERN,
  QUESTION_PRIORITIES,
  QUESTION_STATUSES,
  QuestionError,
  setQuestionStatusCore,
  type QuestionView,
} from '@/lib/questions/core';
import { importAnswersCore } from '@/lib/questions/import-answers';

const locSchema = z.record(z.string(), z.string().max(8000));

const questionOutput = z.object({
  id: z.string(),
  code: z.string(),
  status: z.string(),
  priority: z.string(),
  question: z.record(z.string(), z.string()),
  answer: z.record(z.string(), z.string()),
  answeredBy: z.string().nullable(),
  answeredAt: z.string().nullable(),
  resolution: z.string().nullable(),
  screen: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  item: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  changeRequestId: z.string().nullable(),
  createdAt: z.string(),
});

function out(q: QuestionView, lang: string) {
  return {
    id: q.id,
    code: q.code,
    status: q.status,
    priority: q.priority,
    question: q.body as Record<string, string>,
    answer: q.answer as Record<string, string>,
    answeredBy: q.answeredBy,
    answeredAt: q.answeredAt?.toISOString() ?? null,
    resolution: q.resolution,
    screen: q.screen,
    item: q.item ? { id: q.item.id, code: q.item.code, name: locTextOrAny(q.item.name as LocMap, lang) } : null,
    changeRequestId: q.changeRequest?.id ?? null,
    createdAt: q.createdAt.toISOString(),
  };
}

const ok = <T extends Record<string, unknown>>(sc: T): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(sc) }], structuredContent: sc });

async function primaryLanguage(projectId: string) {
  return (await prisma.project.findUnique({ where: { id: projectId }, select: { primaryLanguage: true } }))?.primaryLanguage ?? 'en';
}

async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof QuestionError) return businessError(e.message);
    throw e;
  }
}

/** A question named by its id, or by the code list_questions shows ("Q-3", or "sc0101/Q13" for an imported one). */
const questionRefShape = {
  questionId: idSchema.optional().describe('A question id from list_questions[].id. Or give projectId + code.'),
  projectId: idSchema.optional().describe('With `code`: the project the question belongs to.'),
  code: z
    .string()
    .max(300)
    .regex(QUESTION_CODE_PATTERN, 'code looks like "Q-3", or "sc0101/Q13" for an imported question')
    .optional()
    .describe(
      'The question\'s code as list_questions[].code shows it (with projectId), instead of questionId: "Q-3", or "sc0101/Q13" for a question ' +
        'imported from a spec folder (a bare "Q13" works when only one screen has it).',
    ),
};

async function resolveQuestionId(actor: SessionUser, input: { questionId?: string; projectId?: string; code?: string }): Promise<string | CallToolResult> {
  if (input.questionId) return input.questionId;
  if (!input.code || !input.projectId) return businessError('give questionId, or projectId and code ("Q-3")');
  // The project first, so a code never tells someone outside it whether that question exists.
  const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
  if (!gate.ok) return gate.result;
  return findQuestionIdByCode(input.projectId, input.code);
}

export function registerQuestionTools(server: McpServer, actor: SessionUser): void {
  registerQuestionReads(server, actor);
  registerQuestionWrites(server, actor);
}

function registerQuestionReads(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor);

  server.registerTool(
    'list_questions',
    {
      title: 'List the Q&A with the client',
      description:
        'Lists the project\'s questions to the client (Q&A, 質問管理表), oldest first: `code` (Q-n; a question imported from a spec folder shows its key, e.g. sc0101/Q13), `status` (open = waiting for the client, ' +
        'answered = the client answered and the team has not acted on it yet, closed = done), the question and answer in each language, and the ' +
        'screen / spec item it is about. Filter by `status`, `screenDbId` or `nodeId`. Read it before writing a spec item: an open question on it means ' +
        'that part is not decided yet, and an answered one may mean the spec still has to be updated.',
      inputSchema: z.object({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        status: z.enum(QUESTION_STATUSES).optional(),
        screenDbId: idSchema.optional(),
        nodeId: idSchema.optional(),
      }),
      outputSchema: z.object({ questions: z.array(questionOutput) }),
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('list_questions', input, () =>
        run(async () => {
          const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
          if (!gate.ok) return gate.result;
          const lang = await primaryLanguage(input.projectId);
          const list = await listQuestionsCore(input.projectId, { status: input.status, screenId: input.screenDbId, nodeId: input.nodeId });
          return ok({ questions: list.map((q) => out(q, lang)) });
        }),
      ),
  );

}

function registerQuestionWrites(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor, 'write');
  server.registerTool(
    'create_questions',
    {
      title: 'Ask the client questions',
      description:
        `Creates up to ${QUESTION_BATCH_MAX} questions for the client in one call (all or nothing), numbered Q-n. Use it whenever the requirement ` +
        'leaves something undecided (a limit, an error message, who may do what, an edge case) instead of guessing: write the spec item with what is ' +
        'known and ask about the rest. One question per point, answerable on its own, in the project\'s languages (the client\'s language first; ' +
        'list_projects shows them). Attach it to the spec item (`nodeId`) or the screen (`screenDbId`) it is about; neither = project-wide. ' +
        '`priority` high = blocks development. The team sends them to the client as the Q&A sheet (export_excel kind "qa"). Needs the editor role.',
      inputSchema: z.object({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        items: z
          .array(
            z.object({
              question: locSchema.describe('The question per language, e.g. { "ja": "…", "vi": "…" }.'),
              screenDbId: idSchema.optional(),
              nodeId: idSchema.optional().describe('A spec item id from get_screen_spec.'),
              priority: z.enum(QUESTION_PRIORITIES).optional(),
            }),
          )
          .min(1)
          .max(QUESTION_BATCH_MAX),
      }),
      outputSchema: z.object({ created: z.array(z.object({ id: z.string(), code: z.string() })) }),
    },
    async (input) =>
      guard('create_questions', input, () =>
        run(async () => {
          const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
          if (!gate.ok) return gate.result;
          const created = await createQuestionsCore({ actorId: actor.id, via: 'agent' }, input.projectId, input.items.map((i) => ({
            body: i.question,
            screenId: i.screenDbId,
            nodeId: i.nodeId,
            priority: i.priority,
          })));
          return ok({ created: created.map((q) => ({ id: q.id, code: q.code })) });
        }),
      ),
  );

  server.registerTool(
    'answer_question',
    {
      title: 'Record the client\'s answer',
      description:
        'Records the client\'s answer to one question (merged per language; `answeredBy` = who answered on the client side, `answeredAt` = ' +
        'YYYY-MM-DD, default today). An open question becomes answered. Use it when the person pastes the client\'s reply; for a whole returned ' +
        'Q&A sheet, run `canonspec qa-import <file>` instead. Then update the spec the answer affects and close the question with set_question_status. ' +
        'Needs the editor role.',
      inputSchema: z.object({
        ...questionRefShape,
        answer: locSchema,
        answeredBy: z.string().max(200).optional(),
        answeredAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      }),
      outputSchema: z.object({ question: questionOutput }),
    },
    async (input) =>
      guard('answer_question', input, () =>
        run(async () => {
          const questionId = await resolveQuestionId(actor, input);
          if (typeof questionId !== 'string') return questionId;
          const gate = await mcpAuthorize(actor, { questionId }, ['editor'], 'unknown question id');
          if (!gate.ok) return gate.result;
          const projectId = gate.access.projectId;
          const q = await answerQuestionCore(projectId, questionId, {
            answer: input.answer,
            answeredBy: input.answeredBy,
            answeredAt: input.answeredAt ? new Date(`${input.answeredAt}T12:00:00`) : undefined,
          });
          return ok({ question: out(q, await primaryLanguage(projectId)) });
        }),
      ),
  );

  server.registerTool(
    'set_question_status',
    {
      title: 'Close or reopen a question',
      description:
        'Closes a question once the team has acted on the answer (`resolution`, required to close: what was done, e.g. "Spec #3 max updated to 500,000 (AC-4)", ' +
        'or "no spec change: confirms #3"; ' +
        '`changeRequestId` when the change went through a change request), or reopens it (`status: "open"`; it comes back as answered when it has ' +
        'an answer). Needs the editor role.',
      inputSchema: z.object({
        ...questionRefShape,
        status: z.enum(['open', 'closed']),
        resolution: z.string().max(4000).optional(),
        changeRequestId: idSchema.optional(),
      }),
      outputSchema: z.object({ question: questionOutput }),
    },
    async (input) =>
      guard('set_question_status', input, () =>
        run(async () => {
          const questionId = await resolveQuestionId(actor, input);
          if (typeof questionId !== 'string') return questionId;
          const gate = await mcpAuthorize(actor, { questionId }, ['editor'], 'unknown question id');
          if (!gate.ok) return gate.result;
          const projectId = gate.access.projectId;
          const q = await setQuestionStatusCore(projectId, questionId, input);
          return ok({ question: out(q, await primaryLanguage(projectId)) });
        }),
      ),
  );

  server.registerTool(
    'import_question_answers',
    {
      title: 'Import the client\'s answered Q&A sheet',
      description:
        'For the canonspec CLI: `canonspec qa-import <file>` reads the Excel file and calls this tool. Do not call it yourself with a file you ' +
        'encoded. Records every answer in the returned Q&A sheet (in the project\'s primary language) and reports which questions changed; ' +
        '`reopened` = closed questions whose answer the client changed, back to answered: check the spec change made for the old answer.',
      inputSchema: z.object({
        projectId: idSchema,
        fileBase64: z.string().max(14_000_000),
      }),
      outputSchema: z.object({ updated: z.array(z.string()), unchanged: z.array(z.string()), unknown: z.array(z.string()), reopened: z.array(z.string()) }),
    },
    async (input) =>
      guard('import_question_answers', { projectId: input.projectId }, () =>
        run(async () => {
          const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
          if (!gate.ok) return gate.result;
          return ok({ ...(await importAnswersCore(input.projectId, Buffer.from(input.fileBase64, 'base64'))) });
        }),
      ),
  );
}
