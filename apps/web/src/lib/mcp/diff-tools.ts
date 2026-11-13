// diff_screen_spec (2026-11-13-mcp-lookup-partial-diff, section 3): what changed on a screen
// since a fingerprint the agent holds (or since the last approval), instead of re-reading it.
import 'server-only';
import {
  agentSpecItemInclusion,
  buildAgentSpecJson,
  buildItemUrl,
  diffAgentSpecInputs,
  itemLinkTarget,
  pickUrlLocale,
  renderAgentSpecDiffMarkdown,
  type DiffScreenSpecResult,
} from '@screen-spec/shared';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { buildAgentSpecInput } from '@/lib/agent-spec/build-input';
import { findScreenSnapshot, recordScreenSnapshot, snapshotContentOf, type StoredSnapshot } from '@/lib/agent-spec/snapshots';
import { appUrlBase } from '@/lib/app-url';
import type { SessionUser } from '@/lib/auth-guard';
import { routing } from '@/i18n/routing';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { resolveReadLanguage } from '@/lib/mcp/read-shared';
import { resolveScreenRef, screenRefInputShape } from '@/lib/mcp/screen-ref';
import { agentSpecJsonItemSchema } from '@/lib/mcp/tools';
import type { ToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { prisma } from '@/lib/prisma';

const NOTE_OTHER_LANGUAGES =
  'Content changed only in other languages or in fields this view does not show; read get_screen_spec with another locale if needed.';

const fieldChangeSchema = z.object({ field: z.string(), before: z.unknown(), after: z.unknown() });

export function registerDiffTools(server: McpServer, guard: ToolGuard, actor: SessionUser): void {
  const inputSchema = z.object({
    ...screenRefInputShape,
    sinceFingerprint: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe('The contentFingerprint you implemented against (from get_screen_spec, or a write tool\'s newFingerprint, or a previous diff\'s currentFingerprint). Pass this OR sinceApproved.'),
    sinceApproved: z
      .literal(true)
      .optional()
      .describe('Compare against the last approved version of the screen. Pass this OR sinceFingerprint.'),
    locale: z.string().optional().describe("Which of the project's spec languages to compare in. Defaults to the project's primary language."),
    format: z.enum(['markdown', 'json']).optional().describe('"markdown" (default) or "json" (structured).'),
  });
  const sectionRef = z.object({ id: z.string(), code: z.string(), name: z.string() });
  const outputSchema = z.object({
    baseline: z.object({ fingerprint: z.string(), createdAt: z.string(), pinned: z.boolean() }),
    currentFingerprint: z.string(),
    unchanged: z.boolean(),
    note: z.string().optional(),
    screen: z.array(fieldChangeSchema),
    sections: z.object({
      added: z.array(sectionRef),
      removed: z.array(sectionRef),
      changed: z.array(sectionRef.extend({ fields: z.array(fieldChangeSchema) })),
    }),
    designs: z.object({
      added: z.array(z.object({ id: z.string(), label: z.string() })),
      removed: z.array(z.object({ id: z.string(), label: z.string() })),
    }),
    items: z.object({
      added: z.array(agentSpecJsonItemSchema),
      removed: z.array(z.object({ id: z.string(), badge: z.number(), name: z.string(), sectionId: z.string().optional() })),
      changed: z.array(
        z.object({ id: z.string(), badge: z.number(), name: z.string(), url: z.string().optional(), fields: z.array(fieldChangeSchema) }),
      ),
    }),
    counts: z.object({ added: z.number(), removed: z.number(), changed: z.number() }),
  });

  server.registerTool(
    'diff_screen_spec',
    {
      title: 'Diff a screen\'s spec',
      description:
        'Use this when updating code for a screen whose spec has changed: it returns only what changed (added items in full, removed items, changed fields as before/after, sections, designs) ' +
        'instead of the whole screen. Pass the screen (`screenDbId` or `screenCode`) and the baseline: `sinceFingerprint` = the contentFingerprint you implemented against ' +
        '(from get_screen_spec, a write tool\'s newFingerprint, or an earlier diff), or `sinceApproved: true` as a fallback when you no longer hold one ' +
        '(compares with the last approved version). Keep the returned `currentFingerprint` as your new baseline. ' +
        'An old fingerprint can be pruned (only the newest 30 per screen plus approved versions are kept); the error then says so. ' +
        'Text is compared in one `locale`, so an edit in another language shows as `unchanged: false` with a `note` and zero counts.',
      inputSchema,
      outputSchema,
    },
    async (input) =>
      guard('diff_screen_spec', input, async () => {
        if ((input.sinceFingerprint !== undefined) === (input.sinceApproved === true)) {
          return businessError('pass exactly one of sinceFingerprint or sinceApproved');
        }
        const ref = await resolveScreenRef(actor, input);
        if (!ref.ok) return ref.result;
        const screenDbId = ref.screenDbId;
        const gate = await mcpAuthorize(actor, { screenId: screenDbId }, [], 'unknown screen id');
        if (!gate.ok) return gate.result;

        const current = await buildAgentSpecInput(screenDbId);
        if (!current) return businessError('unknown screen id');
        const language = resolveReadLanguage(input.locale, current.project);
        if (!language.ok) return businessError(language.error);
        const locale = language.language;

        let baseline: StoredSnapshot | null = null;
        if (input.sinceFingerprint === current.contentFingerprint) {
          // The agent already holds the current version: nothing changed, whether or not a
          // snapshot row exists (pre-release fingerprint, or a lost fire-and-forget read record).
          await recordScreenSnapshot(prisma, current);
          baseline = await findScreenSnapshot(prisma, screenDbId, { fingerprint: current.contentFingerprint });
        } else if (input.sinceFingerprint !== undefined) {
          baseline = await findScreenSnapshot(prisma, screenDbId, { fingerprint: input.sinceFingerprint });
        } else {
          baseline = await findScreenSnapshot(prisma, screenDbId, { latestPinned: true });
          if (!baseline && current.screen.status === 'approved') {
            // Approved before snapshots existed: the current content is the approved version.
            await recordScreenSnapshot(prisma, current);
            baseline = await findScreenSnapshot(prisma, screenDbId, { latestPinned: true });
          }
        }
        if (!baseline) {
          if (input.sinceApproved) return businessError('no approval recorded for this screen, so there is no approved baseline -- pass sinceFingerprint instead');
          const hasApproval = current.screen.status === 'approved' || (await findScreenSnapshot(prisma, screenDbId, { latestPinned: true })) !== null;
          return businessError(
            `no snapshot of this screen with fingerprint ${input.sinceFingerprint} (it was pruned, never recorded, or belongs to another screen). ` +
              (hasApproval
                ? 'This screen has an approved baseline: call again with sinceApproved: true.'
                : 'No approval is recorded for this screen, so sinceApproved: true will not work either -- read the whole screen with get_screen_spec.'),
          );
        }

        // Recorded like a read, after the baseline lookup (recording can prune old snapshots), so
        // the fingerprint we return is usable as the next baseline.
        await recordScreenSnapshot(prisma, current);

        const baselineInfo = { fingerprint: baseline.fingerprint, createdAt: baseline.createdAt.toISOString(), pinned: baseline.pinned };
        const diff = diffAgentSpecInputs(baseline.data, snapshotContentOf(current), locale);
        const unchanged = baseline.fingerprint === current.contentFingerprint;

        const base = appUrlBase();
        const urlLocale = pickUrlLocale(locale, routing.defaultLocale);
        const urlOf = (item: (typeof current.items)[number]) =>
          buildItemUrl(base, {
            projectId: current.project.id,
            screenId: current.screen.id,
            nodeId: item.id,
            target: itemLinkTarget(agentSpecItemInclusion(item)),
            locale: urlLocale,
          });
        const itemsById = new Map(current.items.map((i) => [i.id, i]));
        const json = buildAgentSpecJson(current, locale);
        const added = diff.items.addedIds.flatMap((id) => {
          const jsonItem = json.items.find((i) => i.id === id);
          const item = itemsById.get(id);
          return jsonItem && item ? [{ ...jsonItem, url: urlOf(item) }] : [];
        });
        const changed = diff.items.changed.map((c) => {
          const item = itemsById.get(c.id);
          return item ? { ...c, url: urlOf(item) } : c;
        });

        const result: DiffScreenSpecResult = {
          baseline: baselineInfo,
          currentFingerprint: current.contentFingerprint,
          unchanged,
          ...(!unchanged && diff.empty ? { note: NOTE_OTHER_LANGUAGES } : {}),
          screen: diff.screen,
          sections: diff.sections,
          designs: diff.designs,
          items: { added, removed: diff.items.removed, changed },
          counts: diff.counts,
        };
        const text =
          (input.format ?? 'markdown') === 'json'
            ? JSON.stringify(result)
            : renderAgentSpecDiffMarkdown(result, { screenCode: current.screen.screenCode, name: current.screen.name });
        return { content: [{ type: 'text', text }], structuredContent: result };
      }),
  );
}
