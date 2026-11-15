// Project creation. No fingerprint at all -- a brand-new project has no Screen/Node content to hash yet.
// Used by both the UI action and MCP's create_project. Holds the creation rule itself (admin, or
// lead of a team) so the UI action and MCP's create_project cannot drift; grants the creator
// `editor` + `maintainer` and, for a team project, the team viewer.
import 'server-only';
import { NEW_PROJECT_PRIMARY_SPEC_LANGUAGE, NEW_PROJECT_SPEC_LANGUAGES, validateProjectLanguages, type ProjectLanguageConfig } from '@screen-spec/shared';
import { prisma } from '@/lib/prisma';
import { lockActiveUser } from '@/lib/org-users-core';
import type { SessionUser } from '@/lib/auth-guard';
import type { ActionResult } from './action-result';
import { classifySpecWriteError } from './errors';

export interface CreateProjectInput {
  name: string;
  /** The team the project belongs to. Optional for an admin; for a lead of several teams, required. */
  teamId?: string | null;
  /** Ordered spec languages. Absent: NEW_PROJECT_SPEC_LANGUAGES, or `[primaryLanguage]` when only that is given. */
  languages?: string[];
  /** Absent: the first of `languages`, or NEW_PROJECT_PRIMARY_SPEC_LANGUAGE when neither is given. */
  primaryLanguage?: string;
}

export const CREATE_PROJECT_ERROR = {
  notAllowed: 'Only admins and team leads can create projects.',
  chooseTeam: 'Choose which of your teams this project belongs to.',
  notYourTeam: 'You can only create projects for a team you lead.',
  unknownTeam: 'That team does not exist.',
  invalidLanguages: 'Choose at least one supported language, and make the primary language one of them.',
} as const;

export interface CreateProjectCoreData {
  projectId: string;
}

function resolveLanguages(input: CreateProjectInput): ProjectLanguageConfig {
  if (input.languages) return { languages: input.languages, primaryLanguage: input.primaryLanguage ?? input.languages[0] ?? '' };
  if (input.primaryLanguage) return { languages: [input.primaryLanguage], primaryLanguage: input.primaryLanguage };
  return { languages: [...NEW_PROJECT_SPEC_LANGUAGES], primaryLanguage: NEW_PROJECT_PRIMARY_SPEC_LANGUAGE };
}

/** Which team (if any) a new project goes to, or the reason the actor may not create it. */
async function resolveCreationTeam(actor: SessionUser, requested: string | null): Promise<{ ok: true; teamId: string | null } | { ok: false; error: string }> {
  if (actor.role === 'admin') {
    if (!requested) return { ok: true, teamId: null };
    const team = await prisma.team.findUnique({ where: { id: requested }, select: { id: true } });
    return team ? { ok: true, teamId: team.id } : { ok: false, error: CREATE_PROJECT_ERROR.unknownTeam };
  }
  const led = await prisma.teamMember.findMany({ where: { userId: actor.id, isLead: true }, select: { teamId: true } });
  if (led.length === 0) return { ok: false, error: CREATE_PROJECT_ERROR.notAllowed };
  if (!requested) return led.length === 1 ? { ok: true, teamId: led[0].teamId } : { ok: false, error: CREATE_PROJECT_ERROR.chooseTeam };
  return led.some((m) => m.teamId === requested) ? { ok: true, teamId: requested } : { ok: false, error: CREATE_PROJECT_ERROR.notYourTeam };
}

export async function createProjectCore(actor: SessionUser, input: CreateProjectInput): Promise<ActionResult<CreateProjectCoreData>> {
  try {
    const name = input.name.trim();
    if (!name) {
      return { success: false, error: 'Project name is required' };
    }
    const languages = resolveLanguages(input);
    if (!validateProjectLanguages(languages).ok) return { success: false, error: CREATE_PROJECT_ERROR.invalidLanguages };
    const team = await resolveCreationTeam(actor, input.teamId?.trim() || null);
    if (!team.ok) return { success: false, error: team.error };

    // Project, creator grant and team grant land together: a project that exists with nobody
    // able to see it (but admins) is exactly the state this must never leave behind.
    //
    // The actor was resolved before this call, so a deactivation may have landed since. Lock the
    // actor's row as active first (lockActiveUser, same as every other grant path): a deactivated
    // actor gets notAllowed, and a deactivation racing this waits and then removes the grant.
    const project = await prisma.$transaction(async (tx) => {
      if (!(await lockActiveUser(tx, actor.id))) return null;
      const created = await tx.project.create({ data: { name, languages: languages.languages, primaryLanguage: languages.primaryLanguage } });
      await tx.projectMemberGrant.create({ data: { projectId: created.id, userId: actor.id, roles: ['editor', 'maintainer'] } });
      if (team.teamId) await tx.projectTeamGrant.create({ data: { projectId: created.id, teamId: team.teamId, roles: [] } });
      return created;
    });
    if (!project) return { success: false, error: CREATE_PROJECT_ERROR.notAllowed };
    return { success: true, data: { projectId: project.id } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, 'createProjectCore') };
  }
}
