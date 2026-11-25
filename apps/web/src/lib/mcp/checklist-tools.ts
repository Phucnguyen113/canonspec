// Checklist MCP tools (2026-11-25-agent-first, contract C3): the team's own QA checklist (xlsx, or
// csv exported from a spreadsheet) read, matched to the project's acceptance criteria, recorded,
// laid out from rows, and filled in -- by code, so a 4,000-row file never passes through a model.
// Files travel base64; the text part of every result is a short report and never carries a file.
import 'server-only';
import { revalidatePath } from 'next/cache';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { SessionUser } from '@/lib/auth-guard';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { idSchema } from '@/lib/mcp/write-schemas';
import { checklistProfileSchema, ChecklistError, resolveProfile } from '@/lib/checklist/profile';
import { MAX_FILE_BYTES } from '@/lib/checklist/grid';
import { exportRowSchema, EXPORT_ROWS_MAX } from '@/lib/checklist/export';
import { checklistUpdateSchema, UPDATES_MAX } from '@/lib/checklist/update';
import { exportText, importText, inspectText, updateText } from '@/lib/checklist/report';
import { checklistExportCore, checklistImportCore, checklistInspectCore, checklistUpdateCore } from '@/lib/checklist/server';

// base64 of MAX_FILE_BYTES, rounded up.
const BASE64_MAX = Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4;

const fileInput = {
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  fileBase64: z.string().min(1).max(BASE64_MAX).describe('The checklist file, base64 (at most 14 MB decoded).'),
  fileName: z.string().min(1).max(255).describe('Its file name, ending in .xlsx or .csv (a csv is one sheet named after the file).'),
};

const profileInput = checklistProfileSchema.describe(
  'The checklist profile (.canonspec/qa/<name>.profile.json): sheets {include, exclude: regex on sheet names; skipHidden (default true)}, ' +
    'header.match (texts that must all be in the header row, searched in rows 1-20), columns {id, screen, role, area, precondition, steps, ' +
    'expected, priority, notes, viewpoint, testData: header text or texts}, runs [{env, result, tester, date, note, bug: header texts}], ' +
    'results {pass, fail, pending, na: words}, refs {columns (default ["id","notes"]), ac (default "AC-(\\\\d+)"), specVersion (default ' +
    '"Spec v(\\\\d+)")}, screen.from ("sheet" | "column"), dateFormat ("dmy" default | "mdy" | "ymd"). A header cell matches a text when ' +
    'the cell, or one of its lines, starts with it (case, spaces and a trailing "(*)" ignored).',
);

function decode(b64: string): Buffer {
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length === 0) throw new ChecklistError('fileBase64 is empty or not base64');
  if (buffer.length > MAX_FILE_BYTES) throw new ChecklistError('The file is larger than 14 MB.');
  return buffer;
}

async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ChecklistError) return businessError(e.message);
    throw e;
  }
}

const reply = (text: string, sc: Record<string, unknown>): CallToolResult => ({ content: [{ type: 'text', text }], structuredContent: sc });

const wordCounts = z.record(z.string(), z.number());

const inspectOutput = z.object({
  sheets: z.array(
    z.object({
      name: z.string(),
      hidden: z.boolean(),
      headerRow: z.number().nullable(),
      columns: z.array(z.object({ col: z.string(), header: z.string(), samples: z.array(z.string()) })),
      dataRows: z.number(),
      groupRows: z.number(),
      resultWords: wordCounts,
      acRefs: z.number(),
    }),
  ),
  profile: z
    .object({
      name: z.string(),
      sheets: z.array(
        z.object({
          name: z.string(),
          screenCode: z.string().nullable(),
          rows: z.number(),
          groupRows: z.number(),
          refs: z.number(),
          unknownResults: wordCounts,
          missingColumns: z.array(z.string()),
        }),
      ),
    })
    .optional(),
});

const importOutput = z.object({
  screens: z.array(
    z.object({
      screenCode: z.string(),
      sheets: z.array(z.string()),
      rows: z.number(),
      results: z.object({ pass: z.number(), fail: z.number(), pending: z.number(), na: z.number(), blank: z.number() }),
      ac: z.array(z.object({ code: z.string(), result: z.enum(['ok', 'ng', 'hold', 'na']).nullable(), rows: z.number(), failing: z.array(z.string()) })),
      rowsWithoutAc: z.array(z.string()),
      acWithoutRows: z.array(z.string()),
      olderSpecRows: z.array(z.string()),
      specVersion: z.number().nullable(),
      unknownAcRefs: z.array(z.string()),
    }),
  ),
  unmatchedSheets: z.array(z.string()),
  sheetsWithoutHeader: z.array(z.string()),
  rowsWithoutScreen: z.number(),
  unknownResults: wordCounts,
  recorded: z.object({ updated: z.array(z.string()), unchanged: z.number(), older: z.array(z.string()) }).optional(),
});

export function registerChecklistTools(server: McpServer, actor: SessionUser): void {
  registerChecklistReads(server, actor);
  registerChecklistImport(server, actor);
}

function registerChecklistReads(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor);

  server.registerTool(
    'checklist_inspect',
    {
      title: 'Inspect a checklist file',
      description:
        'Reads a QA checklist file and reports, per sheet: hidden or not, the header row it finds (without a profile: the row in the first 20 that ' +
        'looks most like column titles), each column with its header and three sample values, data and group rows, the result words in the ' +
        'result columns and the number of AC references ("AC-n"). With `profile`: per sheet the profile reads, the screen it resolves to (a ' +
        'screen code of the project in the sheet name, else in the screen column), rows, group rows, AC refs, result words the profile does not ' +
        'know and the profile texts it cannot find (`missingColumns`). `sheet` (regex) limits the sheets. Writes nothing.',
      inputSchema: z.object({
        ...fileInput,
        profile: profileInput.optional(),
        sheet: z.string().min(1).max(300).optional().describe('Regex on sheet names (case-insensitive).'),
      }),
      outputSchema: inspectOutput,
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('checklist_inspect', input, () =>
        run(async () => {
          const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
          if (!gate.ok) return gate.result;
          const profile = input.profile ? resolveProfile(input.profile) : undefined;
          let sheet: RegExp | undefined;
          if (input.sheet) {
            try {
              sheet = new RegExp(input.sheet, 'i');
            } catch {
              return businessError('sheet: not a valid regular expression');
            }
          }
          const report = await checklistInspectCore(input.projectId, { buffer: decode(input.fileBase64), fileName: input.fileName }, { profile, sheet });
          return reply(inspectText(report), { ...report });
        }),
      ),
  );

  server.registerTool(
    'checklist_export',
    {
      title: 'Lay checklist rows into the team\'s template',
      description:
        'Builds an .xlsx checklist. Rows come from `rows` (one object per row: screen, id, area (text or texts), role, precondition, steps, ' +
        'expected, priority, notes, viewpoint, testData, ac (AC numbers of that screen); `{ group }` alone is a group row) or from `fromAc` ' +
        '(one row per acceptance criterion of the screens given, default all: id <screen>-AC-<n>, area = section, precondition = Given, steps = ' +
        'When, expected = Then). One sheet per screen, named by its code. With `templateBase64`, the template sheet (`templateSheet`, else the ' +
        'first sheet with the profile\'s header row) is copied per screen: values, styles, merges, widths, heights and dropdowns above the header, ' +
        'new rows styled and validated like its first data row, and summary formulas above the header that count the table stretched to the last ' +
        'row. `into` keeps the template\'s other sheets (the new ones are added). Without a template, a plain sheet with the profile\'s header ' +
        'texts. Each row gets a stamp line "Spec v<screen version> · AC-1, AC-2" in its first reference column other than id (notes by default). ' +
        'Returns the file name, sheets, rows and warnings; `includeFile` adds the file as base64 (for the canonspec CLI, which writes it).',
      inputSchema: z.object({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        profile: profileInput,
        rows: z.array(exportRowSchema).min(1).max(EXPORT_ROWS_MAX).optional().describe('The rows to write. Pass this OR fromAc.'),
        fromAc: z.object({ screens: z.array(z.string().min(1).max(200)).max(500).optional() }).optional().describe('Build the rows from the acceptance criteria. Pass this OR rows.'),
        templateBase64: z.string().min(1).max(BASE64_MAX).optional().describe('The team\'s template workbook (.xlsx), base64.'),
        templateSheet: z.string().min(1).max(200).optional().describe('The template sheet to copy (exact name).'),
        into: z.boolean().optional().describe('Keep the template\'s other sheets in the result.'),
        includeFile: z.boolean().optional().describe('Also return the file as base64.'),
      }),
      outputSchema: z.object({ fileName: z.string(), sheets: z.array(z.string()), rows: z.number(), warnings: z.array(z.string()), base64: z.string().optional() }),
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('checklist_export', { projectId: input.projectId }, () =>
        run(async () => {
          const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
          if (!gate.ok) return gate.result;
          const profile = resolveProfile(input.profile);
          const built = await checklistExportCore(input.projectId, {
            profile,
            rows: input.rows,
            fromAc: input.fromAc,
            template: input.templateBase64 ? decode(input.templateBase64) : undefined,
            templateSheet: input.templateSheet,
            into: input.into,
          });
          const fileName = `checklist-${profile.name.replace(/[^\p{L}\p{N}._-]+/gu, '-')}.xlsx`;
          const summary = { fileName, sheets: built.sheets, rows: built.rows, warnings: built.warnings };
          return reply(exportText(summary), input.includeFile ? { ...summary, base64: built.buffer.toString('base64') } : summary);
        }),
      ),
  );

  server.registerTool(
    'checklist_update',
    {
      title: 'Write results into a checklist file',
      description:
        'Sets result / tester / date / note cells in a checklist file for the rows with each update\'s `id` (on every sheet the profile reads, ' +
        'or only `sheet`), in run `run` (1-based number, or the run\'s env such as "Safari"; default the first run). `result` is a word of the ' +
        'profile, or a kind (pass, fail, pending, na; also ok, ng, hold) written as the profile\'s first word for it. `date` is YYYY-MM-DD. ' +
        'Everything else in the file is kept. Returns the number of rows updated, the ids not found, warnings and the file (base64, same format ' +
        'as the input). Records nothing in Canonspec.',
      inputSchema: z.object({
        ...fileInput,
        profile: profileInput,
        updates: z.array(checklistUpdateSchema).min(1).max(UPDATES_MAX),
      }),
      outputSchema: z.object({ updated: z.number(), notFound: z.array(z.string()), warnings: z.array(z.string()), base64: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('checklist_update', { projectId: input.projectId }, () =>
        run(async () => {
          const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
          if (!gate.ok) return gate.result;
          const profile = resolveProfile(input.profile);
          const result = await checklistUpdateCore({ buffer: decode(input.fileBase64), fileName: input.fileName }, profile, input.updates);
          const summary = { updated: result.updated, notFound: result.notFound, warnings: result.warnings };
          return reply(updateText(summary), { ...summary, base64: result.buffer.toString('base64') });
        }),
      ),
  );
}

function registerChecklistImport(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor, 'write');

  server.registerTool(
    'checklist_import',
    {
      title: 'Import results from a checklist file',
      description:
        'Reads a filled-in QA checklist with a profile and reports per screen: rows, results by kind, per acceptance criterion the result over ' +
        'every row and run that references it (any fail -> ng; else any pending -> hold; else any blank -> null, in progress; else any pass -> ok; ' +
        'else na), rows with no AC, AC with no row, rows stamped with an older spec version, AC refs the screen does not have; plus sheets with no ' +
        'screen of the project, rows with no screen and result words the profile does not know (counted as blank). A run whose result column is ' +
        'empty on every row of a sheet is left out for that sheet. Without `dryRun` (editor role) it records each non-null AC result -- latest ' +
        'date, its tester, a note "<n> rows: <p> pass, <f> fail (<failing ids>)", bug ids from a run bug column -- as the test-spec import does: ' +
        'a result tested on an earlier day than the one recorded is kept out (`recorded.older`), and recording does not mark the criterion edited.',
      inputSchema: z.object({
        ...fileInput,
        profile: profileInput,
        dryRun: z.boolean().optional().describe('Report only; record nothing (viewer role is enough).'),
      }),
      outputSchema: importOutput,
    },
    async (input) =>
      guard('checklist_import', { projectId: input.projectId }, () =>
        run(async () => {
          const gate = await mcpAuthorize(actor, { projectId: input.projectId }, input.dryRun ? [] : ['editor'], 'unknown project id');
          if (!gate.ok) return gate.result;
          const profile = resolveProfile(input.profile);
          const result = await checklistImportCore(input.projectId, { buffer: decode(input.fileBase64), fileName: input.fileName }, profile, !!input.dryRun);
          if (result.recorded?.updated.length) revalidatePath('/', 'layout');
          return reply(importText(result, result.recorded ?? null), { ...result });
        }),
      ),
  );
}
