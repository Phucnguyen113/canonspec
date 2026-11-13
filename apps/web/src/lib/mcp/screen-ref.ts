// Resolves "which screen" for the MCP tools that take either a screen db id or a screen code
// (2026-11-13-mcp-lookup-partial-diff, section 1). A code is only ever searched inside the
// projects the caller can access, so an error never reveals a screen in someone else's project.
import 'server-only';
import type { CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { SessionUser } from '@/lib/auth-guard';
import { idSchema } from '@/lib/mcp/read-shared';
import { businessError } from '@/lib/mcp/write-guards';
import { accessibleProjectIds } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';

export const screenRefInputShape = {
  screenDbId: idSchema.optional().describe('A screen id from list_screens[].id. Pass this OR screenCode.'),
  screenCode: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("A screen code (list_screens[].screenCode), matched exactly. Pass this OR screenDbId; add projectId when the code exists in more than one project."),
  projectId: idSchema.optional().describe('With screenCode: only look in this project (a project id from list_projects[].id).'),
};

export async function resolveScreenRef(
  actor: SessionUser,
  ref: { screenDbId?: string; screenCode?: string; projectId?: string },
): Promise<{ ok: true; screenDbId: string } | { ok: false; result: CallToolResult }> {
  const hasId = ref.screenDbId !== undefined;
  const code = ref.screenCode?.trim();
  const hasCode = code !== undefined && code !== '';
  if (hasId === hasCode) return { ok: false, result: businessError('pass exactly one of screenDbId or screenCode') };
  if (hasId) return { ok: true, screenDbId: ref.screenDbId as string };

  const visible = await accessibleProjectIds(actor);
  if (ref.projectId !== undefined && visible !== 'all' && !visible.includes(ref.projectId)) {
    return { ok: false, result: businessError('unknown project id -- call list_projects for valid ids') };
  }
  const projectFilter =
    ref.projectId !== undefined ? { projectId: ref.projectId } : visible === 'all' ? {} : { projectId: { in: visible } };
  const screens = await prisma.screen.findMany({
    where: { screenId: code, ...projectFilter },
    select: { id: true, project: { select: { id: true, name: true } } },
    orderBy: [{ project: { name: 'asc' } }, { id: 'asc' }],
  });
  if (screens.length === 0) {
    return { ok: false, result: businessError(`unknown screen code "${code}" -- call list_screens for valid codes`) };
  }
  if (screens.length > 1) {
    const candidates = screens.map((s) => `${s.project.id} (${s.project.name}, screenDbId ${s.id})`).join('; ');
    return {
      ok: false,
      result: businessError(`screen code "${code}" exists in ${screens.length} projects -- call again with projectId: ${candidates}`),
    };
  }
  return { ok: true, screenDbId: screens[0].id };
}
