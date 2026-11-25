// Project-level MCP tools (2026-11-25-agent-first, contract C3): the project's state in a few lines
// (what `canonspec brief` and the kit's session start show), and its spec languages, changed with
// the same role and validation as the settings page.
import 'server-only';
import { revalidatePath } from 'next/cache';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { SessionUser } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { idSchema } from '@/lib/mcp/write-schemas';
import { projectBriefCore } from '@/lib/project-brief';
import { describeProjectLanguagesFailure } from '@/lib/project-languages';

export function registerProjectTools(server: McpServer, actor: SessionUser): void {
  registerProjectBrief(server, actor);
  registerProjectLanguages(server, actor);
}

function registerProjectBrief(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor);
  server.registerTool(
    'get_project_brief',
    {
      title: 'What is waiting in a project',
      description:
        'The project\'s state in counts and a few lines: questions waiting for the client (`openQuestions`), answered but not applied to the ' +
        'spec (`answeredNotApplied`), acceptance criteria whose latest test result is NG (`ng`) or on hold (`hold`), never tested (`untested`), ' +
        'whose spec changed after them (`staleAc`), not confirmed by a person (`suggestedAc`), screens waiting for review (`screensInReview`) ' +
        'and open change requests (`openChangeRequests`). `lines` names them (screen codes, AC-n, Q-n, CR-n); empty when nothing is waiting.',
      inputSchema: z.object({ projectId: idSchema.describe('A project id from list_projects[].id.') }),
      outputSchema: z.object({
        openQuestions: z.number(),
        answeredNotApplied: z.number(),
        ng: z.number(),
        hold: z.number(),
        untested: z.number(),
        staleAc: z.number(),
        suggestedAc: z.number(),
        screensInReview: z.number(),
        openChangeRequests: z.number(),
        lines: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('get_project_brief', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;
        const brief = await projectBriefCore(input.projectId);
        return { content: [{ type: 'text', text: brief.lines.length ? brief.lines.join('\n') : 'Nothing is waiting.' }], structuredContent: { ...brief } };
      }),
  );
}

function registerProjectLanguages(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor, 'write');
  server.registerTool(
    'set_project_languages',
    {
      title: 'Set the project\'s spec languages',
      description:
        'Replaces the project\'s spec languages (ordered: input fields, export columns and the viewer follow this order) and its primary ' +
        'language, which must be one of them. Codes as on the project settings page (e.g. "ja", "vi", "en"). Needs the maintainer role, like ' +
        'the settings page. Changing the primary language re-scores every screen\'s completeness. Returns the configuration now stored.',
      inputSchema: z.object({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        languages: z.array(z.string().min(1).max(16)).min(1).max(20),
        primaryLanguage: z.string().min(1).max(16),
      }),
      outputSchema: z.object({ languages: z.array(z.string()), primaryLanguage: z.string() }),
    },
    async (input) =>
      guard('set_project_languages', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['maintainer'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const next = { languages: input.languages, primaryLanguage: input.primaryLanguage };
        const invalid = describeProjectLanguagesFailure(next);
        if (invalid) return businessError(invalid);
        const { count } = await prisma.project.updateMany({ where: { id: input.projectId }, data: next });
        if (count === 0) return businessError('unknown project id');
        revalidatePath('/', 'layout');
        return { content: [{ type: 'text', text: `Languages: ${next.languages.join(', ')} (primary ${next.primaryLanguage})` }], structuredContent: next };
      }),
  );
}
