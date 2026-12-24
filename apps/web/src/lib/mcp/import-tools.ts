// `import_screen_bundle` / `import_project_bundle` / `finish_source_sync`: the calls
// `canonspec import <folder>` makes after parsing a BrSE spec folder. The server applies each
// bundle in one transaction (upsert by external key; rows edited in Canonspec are never
// overwritten); `dryRun` runs everything and rolls back. The last call closes the run
// (design 2026-12-22-spec-rewrite §5.3). Not for agents to call with hand-written bundles: the
// CLI builds them (images travel as base64, a screenshot is about 1 MB).
import 'server-only';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { buildAppUrl, pickUrlLocale, screenBoardPath } from '@canonspec/shared';
import type { SessionUser } from '@/lib/auth-guard';
import { routing } from '@/i18n/routing';
import { appUrlBase } from '@/lib/app-url';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { mapCoreError } from '@/lib/mcp/write-tools';
import { idSchema } from '@/lib/mcp/write-schemas';
import { prisma } from '@/lib/prisma';
import { finishSourceSync, type FinishSyncResult } from '@/lib/source/finish-sync';
import { classifySpecWriteError } from '@/lib/spec-write/errors';
import { importProjectBundle, type ProjectImportResult } from '@/lib/spec-import/apply-project';
import { ImportRefusedError, importScreenBundle, type ScreenImportResult } from '@/lib/spec-import/apply-screen';
import { projectBundleSchema, refusingOldProjectBundle, refusingOldScreenBundle, screenBundleSchema } from '@/lib/spec-import/bundle-schema';

const kindCounts = z.object({ created: z.number(), updated: z.number(), deleted: z.number(), unchanged: z.number() });
const rowRef = z.object({ kind: z.string(), key: z.string() });
const sourceOutput = z.object({
  added: z.array(z.string()),
  changed: z.array(z.string()),
  removed: z.array(z.string()),
  restored: z.array(z.string()),
  unchanged: z.number(),
});
const staleRef = z.object({ kind: z.string(), key: z.string(), pieces: z.array(z.object({ key: z.string(), removed: z.boolean() })) });
const sourceReport = {
  source: sourceOutput,
  newlyRewritten: z.array(rowRef),
  stale: z.array(staleRef),
  uncovered: z.array(z.string()),
  notRewritten: z.array(z.string()),
  staleDropped: z.array(z.string()),
};

// `satisfies` keeps each schema in step with the result type it describes.
const screenOutput = z.object({
  screenDbId: z.string(),
  screenId: z.string(),
  counts: z.object({ designs: kindCounts, sections: kindCounts, items: kindCounts, rules: kindCounts, acs: kindCounts, questions: kindCounts }),
  deleted: z.array(rowRef),
  sectionsRenamed: z.array(z.object({ code: z.string(), from: z.string(), to: z.string() })),
  designsNotInFile: z.array(z.string()),
  handMade: z.number(),
  unresolved: z.array(z.string()),
  designsReplaced: z.array(z.string()),
  rulesByPrefix: z.record(z.string(), z.number()),
  ...sourceReport,
  previousCommit: z.string().nullable(),
  commit: z.string().nullable(),
  dryRun: z.boolean(),
  historyUrl: z.string(),
}) satisfies z.ZodType<ScreenImportResult & { dryRun: boolean; historyUrl: string }>;

const projectOutput = z.object({
  sharedSpecs: kindCounts,
  actors: kindCounts,
  overview: z.enum(['none', 'created', 'updated', 'unchanged', 'rewritten']),
  skipped: z.array(z.string()),
  covered: z.array(rowRef),
  keptNotInFile: z.array(rowRef),
  sharedLinkedItems: z.number(),
  unresolved: z.array(z.string()),
  ...sourceReport,
  dryRun: z.boolean(),
}) satisfies z.ZodType<ProjectImportResult & { dryRun: boolean }>;

const finishOutput = z.object({
  syncId: z.string(),
  commit: z.string().nullable(),
  previousCommit: z.string().nullable(),
  removedScreens: z.array(z.string()),
}) satisfies z.ZodType<FinishSyncResult>;

const COMMON =
  'Called by `canonspec import <folder>`: do not hand-write a bundle (version 2: the source pieces of the files, and on each row the pieces it came from). ' +
  'Every row has an external key (the id written in the file); a re-import updates in place. ' +
  'A row edited in Canonspec is never overwritten (except a question\'s status, answer and priority, which always follow the file): it becomes rewritten (listed in `newlyRewritten` the first time) and is listed in `stale`, with the pieces concerned, when the file changes or drops its source. ' +
  '`source` says which pieces were added, changed, removed or restored; `uncovered` lists pieces no row shows, and, once the reading layer ' +
  'was written there, pieces shown only verbatim (`notRewritten` names those); `staleDropped`: dropped pieces whose text changed or that left the file. ' +
  '`dryRun: true` applies everything inside the transaction and rolls it back, returning the same report.';

const done = (sc: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(sc) }], structuredContent: sc as Record<string, unknown> });

function refusal(e: unknown) {
  if (e instanceof ImportRefusedError) return businessError(e.message);
  const message = classifySpecWriteError(e, 'import');
  if (message === 'unexpected') throw e; // the guard answers 'internal error' and logs it
  return mapCoreError(message);
}

export function registerImportTools(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor, 'write');

  server.registerTool(
    'import_screen_bundle',
    {
      title: 'Import one parsed screen (spec folder import)',
      description:
        `Applies one screen bundle (screen, design images, sections, items, rules, acceptance criteria, questions) from a BrSE spec folder. ${COMMON} ` +
        'Import the project bundle first: `key:shared/<key>` references resolve only to shared specs that already exist. An approved screen is refused (reopen it first). Imported screens stay draft. ' +
        'Returns per-kind counts, the source report, `deleted` keys, `sectionsRenamed`, `designsNotInFile`, `unresolved` references, `previousCommit` / `commit` and `historyUrl`, the screen board, where a person reviews the screen and its history.',
      inputSchema: refusingOldScreenBundle(
        z.strictObject({
          projectId: idSchema.describe('A project id from list_projects[].id.'),
          bundle: screenBundleSchema,
          dryRun: z.boolean().optional(),
        }),
      ),
      outputSchema: screenOutput,
    },
    async (input) =>
      guard('import_screen_bundle', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        try {
          const result = await importScreenBundle(actor, input.projectId, input.bundle, { force: false, dryRun: input.dryRun === true });
          const project = await prisma.project.findUnique({ where: { id: input.projectId }, select: { primaryLanguage: true } });
          const locale = pickUrlLocale(project?.primaryLanguage, routing.defaultLocale);
          // The board page carries the screen's version history; a dry run created nothing to open.
          const historyUrl = input.dryRun ? '' : buildAppUrl(appUrlBase(), screenBoardPath({ projectId: input.projectId, screenId: result.screenDbId, locale }));
          return done({ ...result, dryRun: input.dryRun === true, historyUrl });
        } catch (e) {
          return refusal(e);
        }
      }),
  );

  server.registerTool(
    'import_project_bundle',
    {
      title: 'Import the project-level parts (spec folder import)',
      description:
        `Applies the project bundle of a BrSE spec folder: shared specs (\`_common/<name>\`, \`docs/<name>\`), the project overview body and its actors. ${COMMON} ` +
        'Shared specs, the overview and actors that disappeared from the folder stay and are listed in `keptNotInFile`; a shared spec whose file has no text is left as it is and listed in `skipped`; a row every piece of which another element rewrote stays as it is and is listed in `covered`. ' +
        '`sharedLinkedItems` counts items a person linked to a rewritten shared spec by hand (they receive the new text). An approved overview is refused.',
      inputSchema: refusingOldProjectBundle(
        z.strictObject({
          projectId: idSchema.describe('A project id from list_projects[].id.'),
          bundle: projectBundleSchema,
          dryRun: z.boolean().optional(),
        }),
      ),
      outputSchema: projectOutput,
    },
    async (input) =>
      guard('import_project_bundle', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        try {
          const result = await importProjectBundle(actor, input.projectId, input.bundle, { force: false, dryRun: input.dryRun === true });
          return done({ ...result, dryRun: input.dryRun === true });
        } catch (e) {
          return refusal(e);
        }
      }),
  );

  server.registerTool(
    'finish_source_sync',
    {
      title: 'Close one spec folder import',
      description:
        'The last call of a `canonspec import` run, after the bundles; never called for a dry run. Records the run as finished, with its `report`. ' +
        'With `complete: true` (the run read the whole folder) the source pieces of every screen not in `screenIds` are marked removed; `removedScreens` names those screens. ' +
        'The screens themselves are not deleted. `screenIds` is every screen found in the folder, including ones that failed or were blocked. ' +
        'Fails when no bundle of this `runId` was stored.',
      inputSchema: z.strictObject({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        runId: z.uuid().describe('The `sync.runId` the bundles of this run carried.'),
        complete: z.boolean(),
        screenIds: z.array(z.string().min(1).max(200)).max(5000),
        report: z.unknown(),
      }),
      outputSchema: finishOutput,
    },
    async (input) =>
      guard('finish_source_sync', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        try {
          return done(await prisma.$transaction((tx) => finishSourceSync(tx, actor, input), { timeout: 30_000 }));
        } catch (e) {
          return refusal(e);
        }
      }),
  );
}
