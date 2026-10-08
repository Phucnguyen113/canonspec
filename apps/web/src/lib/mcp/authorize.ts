// MCP face of lib/project-access.ts (2026-10-02-organization-teams-design). Tools answer
// CallToolResults, never throws, so this turns the access module's two refusals into the
// business errors agents already know: an ungranted id reads exactly like that tool's unknown-id
// message, and a missing role reads `forbidden: …` like the old global role gate did.
import 'server-only';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { ProjectRole } from '@screen-spec/shared';
import { ForbiddenError, type SessionUser } from '@/lib/auth-guard';
import { authorizeFor, ProjectNotFoundError, type AccessTarget, type ProjectAccess } from '@/lib/project-access';
import { NOT_FOUND_ERROR } from '@/lib/spec-write/errors';
import { businessError } from './write-guards';

export async function mcpAuthorize(
  actor: SessionUser,
  target: AccessTarget,
  need: readonly ProjectRole[] = [],
  notFoundMessage: string = NOT_FOUND_ERROR,
): Promise<{ ok: true; access: ProjectAccess } | { ok: false; result: CallToolResult }> {
  try {
    return { ok: true, access: await authorizeFor(actor, target, need) };
  } catch (error) {
    if (error instanceof ProjectNotFoundError) return { ok: false, result: businessError(notFoundMessage) };
    if (error instanceof ForbiddenError) {
      return { ok: false, result: businessError(`forbidden: this API key's user lacks the ${need.join(' or ')} role on this project`) };
    }
    throw error;
  }
}
