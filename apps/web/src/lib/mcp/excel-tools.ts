// `export_excel` (2026-11-20-offshore-pivot-design): the Excel deliverables (画面設計書 /
// テスト仕様書) the client and the QA team receive. The workbook is binary and can be megabytes,
// so the file itself only travels when `includeFile` is set -- the `canonspec excel` command sets
// it and writes the file; an agent calling the tool directly gets the summary and the page where a
// person downloads it, never a base64 blob in its context.
import 'server-only';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { SessionUser } from '@/lib/auth-guard';
import { appUrlBase } from '@/lib/app-url';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { idSchema } from '@/lib/mcp/write-schemas';
import { buildWorkbook, WORKBOOK_KINDS, WorkbookOptionError } from '@/lib/export/excel/build-workbook';
import { pickUrlLocale } from '@canonspec/shared';
import { routing } from '@/i18n/routing';
import { prisma } from '@/lib/prisma';
import { importTestResultsCore, TestImportError } from '@/lib/ac/import-test-results';

export function registerExcelTools(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor);
  server.registerTool(
    'export_excel',
    {
      title: 'Export the Excel deliverables',
      description:
        'Builds one of the project\'s Excel deliverables, in the project\'s primary language: `kind: "spec"` = the screen specification book ' +
        '(screen list, one sheet per screen with the numbered design image, every item of the spec -- drafts and unanchored items too -- ' +
        'and the business rules, change history; shared spec codes never shown) or `kind: "test"` = the test specification book (one row per acceptance ' +
        'criterion with empty result/date/tester/bug columns, summary with live progress formulas) or `kind: "qa"` = the Q&A sheet (質問管理表) to send the ' +
        'client, with yellow answer cells; the client\'s filled-in copy imports back with `canonspec qa-import <file>`. ' +
        'To save the file into the repository or a folder, run `canonspec excel` (or `npx canonspec-sync excel`) in a shell -- it calls this tool ' +
        'with `includeFile` and writes the .xlsx; do not pass `includeFile` yourself (the file is base64 and can be megabytes). ' +
        'Without it the tool returns the file name, counts and `downloadUrl`, the page where a person downloads it.',
      inputSchema: z.object({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        kind: z.enum(WORKBOOK_KINDS as ['spec', 'test', 'qa']).describe('"spec" = screen specification book, "test" = test specification book, "qa" = Q&A sheet for the client.'),
        openOnly: z.boolean().optional().describe('kind "qa" only: just the questions still waiting for the client (open) -- what you send them.'),
        languages: z
          .array(z.string().max(16))
          .max(20)
          .optional()
          .describe('kind "qa" only: the project languages whose question columns the client gets, e.g. ["ja"] to leave out the team\'s own language. Default: all.'),
        includeFile: z.boolean().optional().describe('For the canonspec CLI only: also return the file as base64.'),
      }),
      outputSchema: z.object({
        fileName: z.string(),
        bytes: z.number(),
        screens: z.number(),
        rows: z.number(),
        downloadUrl: z.string(),
        base64: z.string().optional(),
      }),
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('export_excel', input, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;
        let built;
        try {
          built = await buildWorkbook(input.projectId, input.kind, new Date(), { openOnly: input.openOnly, languages: input.languages });
        } catch (e) {
          if (e instanceof WorkbookOptionError) return businessError(e.message);
          throw e;
        }
        if (!built) return businessError('unknown project id');
        const project = await prisma.project.findUnique({ where: { id: input.projectId }, select: { primaryLanguage: true } });
        const locale = pickUrlLocale(project?.primaryLanguage, routing.defaultLocale);
        const base = appUrlBase();
        const summary = {
          fileName: built.fileName,
          bytes: built.buffer.length,
          screens: built.screens,
          rows: built.rows,
          downloadUrl: `${base.origin}${base.basePath}/${locale}/projects/${encodeURIComponent(input.projectId)}/export`,
        };
        const sc = input.includeFile ? { ...summary, base64: built.buffer.toString('base64') } : summary;
        // The text part never carries the file: a client that shows only `content` to a model must
        // not flood it with base64.
        return { content: [{ type: 'text', text: JSON.stringify(summary) }], structuredContent: sc };
      }),
  );

  registerTestResultImport(server, actor);
}

function registerTestResultImport(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor, 'write');
  server.registerTool(
    'import_test_results',
    {
      title: 'Import QA results from the test specification',
      description:
        'For the canonspec CLI: `canonspec test-import <file>` reads the test specification workbook QA filled in and calls this tool. Do not call it ' +
        'yourself with a file you encoded. Stores each criterion\'s latest result (ok / ng / hold / na, date, tester, bug id, note); a row tested on an earlier ' +
        'day than the result already recorded is kept out (`older`: an old copy of the workbook). list_acceptance_criteria ' +
        'and get_screen_spec then show them.',
      inputSchema: z.object({ projectId: idSchema, fileBase64: z.string().max(14_000_000) }),
      outputSchema: z.object({
        updated: z.array(z.string()),
        unchanged: z.number(),
        unknown: z.number(),
        invalid: z.array(z.string()),
        older: z.array(z.string()),
        totals: z.object({ ok: z.number(), ng: z.number(), hold: z.number(), na: z.number() }),
      }),
    },
    async (input) =>
      guard('import_test_results', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        try {
          const sc = { ...(await importTestResultsCore(input.projectId, Buffer.from(input.fileBase64, 'base64'))) };
          return { content: [{ type: 'text', text: JSON.stringify(sc) }], structuredContent: sc };
        } catch (e) {
          if (e instanceof TestImportError) return businessError(e.message);
          throw e;
        }
      }),
  );
}
