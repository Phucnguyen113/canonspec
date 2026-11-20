// Screen version history over MCP (2026-11-20 screen versions): list_screen_versions, plus the
// lookup get_screen_spec (`version`/`at`) and diff_screen_spec (`fromVersion`/`toVersion`) share.
// History starts at a screen's first versioned write or first history read: a screen with no
// versions gets its baseline (its state at that moment) before any lookup.
import 'server-only';
import type { AgentSpecContent, AgentSpecInput } from '@canonspec/shared';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { computeContentFingerprint } from '@/lib/agent-spec/build-input';
import type { SessionUser } from '@/lib/auth-guard';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { resolveScreenRef, screenRefInputShape } from '@/lib/mcp/screen-ref';
import type { ToolGuard } from '@/lib/mcp/tool-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { prisma } from '@/lib/prisma';
import {
  ensureScreenHistory,
  getScreenVersion,
  listScreenVersions,
  type ScreenVersionRow,
  type ScreenVersionSummary,
} from '@/lib/screen-versions/read';

export const HISTORY_STARTS_NOTE =
  "History starts at the screen's first versioned write (or first history read); an earlier time returns an error naming where it starts.";

/** The fingerprint of an agent-spec input as stored in jsonb, where keys holding `undefined` are
 * gone. A live input can carry such keys, which computeContentFingerprint hashes, so a stored
 * version and the live spec are compared with this on both sides, never against the live
 * `contentFingerprint`. */
export function storedContentFingerprint(input: AgentSpecInput): string {
  return computeContentFingerprint(JSON.parse(JSON.stringify(input)) as AgentSpecInput);
}

export interface FoundScreenVersion {
  version: ScreenVersionRow;
  /** The version's content as a full agent-spec input, rendered and diffed like a live read. */
  input: AgentSpecInput;
}

/** One version of a screen by number or time, for an already authorized screen. `at` is echoed
 * in the error as the caller wrote it. */
export async function findScreenVersionForMcp(
  screenId: string,
  by: { number: number } | { at: string },
): Promise<{ ok: true; found: FoundScreenVersion } | { ok: false; result: CallToolResult }> {
  const screen = await prisma.screen.findUnique({
    where: { id: screenId },
    select: { screenId: true, project: { select: { languages: true, primaryLanguage: true } } },
  });
  if (!screen) return { ok: false, result: businessError('unknown screen id') };
  await ensureScreenHistory(screenId);

  const lookup = await getScreenVersion(screenId, 'number' in by ? { number: by.number } : { at: new Date(by.at) });
  if ('error' in lookup) {
    const code = screen.screenId;
    if ('at' in by) {
      return {
        ok: false,
        result: businessError(
          lookup.earliest
            ? `No version of ${code} exists at ${by.at}; history starts at ${lookup.earliest}.`
            : `No version of ${code} exists at ${by.at}.`,
        ),
      };
    }
    const latest = await prisma.screenVersion.findFirst({ where: { screenId }, orderBy: { number: 'desc' }, select: { number: true } });
    return { ok: false, result: businessError(`${code} has no version ${by.number} (latest is ${latest?.number ?? 0}).`) };
  }

  const data = lookup.version.data as unknown as AgentSpecContent;
  // Languages are project configuration, not content (computeContentFingerprint leaves them
  // out): render an old version in the languages the project writes in now.
  const content: AgentSpecContent = {
    ...data,
    project: { ...data.project, languages: screen.project.languages, primaryLanguage: screen.project.primaryLanguage },
  };
  const input: AgentSpecInput = { ...content, generatedAt: new Date().toISOString(), contentFingerprint: '' };
  return { ok: true, found: { version: lookup.version, input: { ...input, contentFingerprint: storedContentFingerprint(input) } } };
}

const versionSummarySchema = z.object({
  number: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  actorName: z.string().nullable(),
  source: z.string(),
  reason: z.string().nullable(),
  changeRequestCode: z.string().optional(),
  events: z.array(z.object({ kind: z.string(), at: z.string(), actorName: z.string().nullable(), note: z.string().nullable().optional() })),
  changes: z
    .object({ itemsAdded: z.number(), itemsRemoved: z.number(), itemsChanged: z.number(), sectionsChanged: z.number() })
    .nullable(),
});

function renderVersionLines(versions: ScreenVersionSummary[]): string[] {
  return versions.flatMap((v) => {
    const counts = v.changes ? `+${v.changes.itemsAdded} −${v.changes.itemsRemoved} ~${v.changes.itemsChanged}` : '—';
    const line = `v${v.number} · ${v.updatedAt} · ${v.actorName ?? v.source} · ${v.reason ?? '—'} · ${counts}${v.changeRequestCode ? ` · ${v.changeRequestCode}` : ''}`;
    const events = v.events.map((e) => `  ${e.kind} · ${e.at} · ${e.actorName ?? '—'}${e.note ? ` · ${e.note}` : ''}`);
    return [line, ...events];
  });
}

export function registerHistoryTools(server: McpServer, guard: ToolGuard, actor: SessionUser): void {
  const inputSchema = z.object({
    ...screenRefInputShape,
    limit: z.number().int().min(1).max(100).optional().describe('How many versions to return, newest first. Default 20, at most 100.'),
  });
  const outputSchema = z.object({
    screenCode: z.string(),
    name: z.string(),
    total: z.number(),
    versions: z.array(versionSummarySchema),
  });

  server.registerTool(
    'list_screen_versions',
    {
      title: "List a screen's spec versions",
      description:
        "Lists a screen's spec versions, newest first: who changed it, when, why, and how much. Read one with get_screen_spec `version`, compare with diff_screen_spec `fromVersion`/`toVersion`. " +
        'Pass the screen (`screenDbId` or `screenCode`). `changes` counts items added, removed and changed against the version before (null for the oldest); ' +
        '`events` are status changes (submitted, approved, reopened, rejected) recorded on that version. ' +
        HISTORY_STARTS_NOTE,
      inputSchema,
      outputSchema,
    },
    async (input) =>
      guard('list_screen_versions', input, async () => {
        const ref = await resolveScreenRef(actor, input);
        if (!ref.ok) return ref.result;
        const screenId = ref.screenDbId;
        const gate = await mcpAuthorize(actor, { screenId }, [], 'unknown screen id');
        if (!gate.ok) return gate.result;

        const screen = await prisma.screen.findUnique({ where: { id: screenId }, select: { screenId: true, name: true } });
        if (!screen) return businessError('unknown screen id');
        const { versions, total } = await listScreenVersions(screenId, { limit: input.limit ?? 20 });
        const structuredContent = { screenCode: screen.screenId, name: screen.name, total, versions };
        const header = `${screen.screenId} — ${screen.name}: ${total} version${total === 1 ? '' : 's'}, newest first${versions.length < total ? ` (showing ${versions.length}; pass a larger limit for more)` : ''}`;
        const text = [header, '', ...renderVersionLines(versions)].join('\n');
        return { content: [{ type: 'text', text }], structuredContent };
      }),
  );
}
