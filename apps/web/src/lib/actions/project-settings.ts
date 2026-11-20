'use server';

// Project-level configuration. Today that is only the spec-language set; `isoCerts` has lived
// on `Project` unread since before there was any surface to edit it, and stays out until
// something actually consumes it.
import { revalidatePath } from 'next/cache';
import { screenCompleteness, sumCompleteness, validateProjectLanguages, type LocMap, type ProjectLanguageConfig } from '@canonspec/shared';
import { localModeEnabled } from '@/lib/local-mode-core';
import { tryAuthorize } from '@/lib/project-access';
import { prisma } from '@/lib/prisma';
import { withUsage } from '@/lib/usage/with-usage';

// The house shape, plus an optional `code`. `error` stays the convention-compliant
// human-readable fallback; `code` exists because the conflict below is the one failure a
// normal admin actually hits, and this page is otherwise entirely in their own language --
// an English sentence in the middle of it reads like a crash, not like a rule.
type FailureCode = 'conflict' | 'not-found';
type ActionResult<T> = { success: true; data: T } | { success: false; error: string; code?: FailureCode };

function describeFailure(config: ProjectLanguageConfig): string | null {
  const result = validateProjectLanguages(config);
  if (result.ok) return null;
  switch (result.failure.kind) {
    case 'empty':
      return 'A project must keep at least its primary language.';
    case 'unknown-code':
      return `Not a selectable language: "${result.failure.code}".`;
    case 'duplicate-code':
      return `Language listed twice: "${result.failure.code}".`;
    case 'primary-not-configured':
      return `Change the primary language before removing "${result.failure.primaryLanguage}".`;
  }
}

/**
 * Replaces the whole language configuration.
 *
 * `expected` is the configuration the admin was looking at when they made the change. Two
 * admins on this page are a read-modify-write race over one row -- both load the same list,
 * each toggles a different language, and a plain `update` would silently drop whichever landed
 * first. The conditional write makes the second one fail loudly instead (code-standards,
 * "never read-then-write"). It is also why the whole config moves as one value rather than as
 * add/remove deltas: reordering has no delta form, so a partial API would need both shapes.
 */
export const updateProjectLanguages = withUsage('updateProjectLanguages', async (
  projectId: string,
  next: ProjectLanguageConfig,
  expected: ProjectLanguageConfig,
): Promise<ActionResult<ProjectLanguageConfig>> => {
  const auth = await tryAuthorize({ projectId }, ['maintainer']);
  if (!auth.ok) return { success: false, error: auth.error };

  // Re-validated here, not just in the client form: a Server Action is a plain HTTP endpoint,
  // so its TypeScript signature is not an enforcement boundary (same posture as
  // spec-items-core's re-validation of itemType).
  const invalid = describeFailure(next);
  if (invalid) return { success: false, error: invalid };

  const { count } = await prisma.project.updateMany({
    where: { id: projectId, languages: { equals: expected.languages }, primaryLanguage: expected.primaryLanguage },
    data: { languages: next.languages, primaryLanguage: next.primaryLanguage },
  });

  if (count === 0) {
    const exists = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
    return exists
      ? { success: false, code: 'conflict', error: 'Someone else changed this project’s languages. Reload the page and try again.' }
      : { success: false, code: 'not-found', error: 'Project not found.' };
  }

  revalidatePath('/', 'layout');
  return { success: true, data: next };
});

export interface PrimaryLanguageImpact {
  currentPrimary: string;
  proposedPrimary: string;
  screensAffected: number;
  approvedScreensAffected: number;
  currentPercent: number;
  proposedPercent: number;
}

/**
 * What changing the primary language would do to this project's numbers, computed before
 * anything is written.
 *
 * Changing it re-scores every screen, including approved ones -- it is the only action in this
 * app that can reverse the state of work someone else finished. A confirmation that says
 * "are you sure?" asks the admin to guess; this one shows them the figure they will be looking
 * at afterwards.
 */
export const previewPrimaryLanguageChange = withUsage('previewPrimaryLanguageChange', async (projectId: string, proposedPrimary: string): Promise<ActionResult<PrimaryLanguageImpact>> => {
  const auth = await tryAuthorize({ projectId }, ['maintainer']);
  if (!auth.ok) return { success: false, error: auth.error };

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      languages: true,
      primaryLanguage: true,
      screens: {
        select: {
          status: true,
          _count: { select: { designs: true } },
          nodes: {
            where: { include: true },
            select: { id: true, itemName: true, sectionId: true, anchorStatus: true, specScope: true, spec: { select: { logic: true } } },
          },
        },
      },
    },
  });
  if (!project) return { success: false, code: 'not-found', error: 'Project not found.' };
  if (!project.languages.includes(proposedPrimary)) {
    return { success: false, error: `"${proposedPrimary}" is not one of this project's languages.` };
  }

  const toInput = (n: (typeof project.screens)[number]['nodes'][number]) => ({
    node: {
      id: n.id,
      itemName: n.itemName as unknown as LocMap,
      sectionId: n.sectionId,
      anchorStatus: n.anchorStatus,
      specScope: n.specScope,
    },
    spec: n.spec ? { logic: n.spec.logic as unknown as LocMap } : null,
  });

  let screensAffected = 0;
  let approvedScreensAffected = 0;
  const current = [];
  const proposed = [];
  for (const screen of project.screens) {
    const inputs = screen.nodes.map(toInput);
    const options = { anchorsRequired: screen._count.designs > 0 };
    const now = screenCompleteness(inputs, project.primaryLanguage, options);
    const then = screenCompleteness(inputs, proposedPrimary, options);
    current.push(now);
    proposed.push(then);
    if (now.completeItems === then.completeItems) continue;
    screensAffected++;
    if (screen.status === 'approved') approvedScreensAffected++;
  }

  return {
    success: true,
    data: {
      currentPrimary: project.primaryLanguage,
      proposedPrimary,
      screensAffected,
      approvedScreensAffected,
      currentPercent: sumCompleteness(current).percentComplete,
      proposedPercent: sumCompleteness(proposed).percentComplete,
    },
  };
});

/**
 * Turns agent confirmation of anchors on or off for the whole project. Off means only people
 * confirm anchors; the MCP tool refuses while it is off. A single boolean write, so there is
 * no read-modify-write race to guard against.
 */
export const updateAgentAnchorConfirm = withUsage('updateAgentAnchorConfirm', async (
  projectId: string,
  allow: boolean,
): Promise<ActionResult<{ allowAgentAnchorConfirm: boolean }>> => {
  const auth = await tryAuthorize({ projectId }, ['maintainer']);
  if (!auth.ok) return { success: false, error: auth.error };
  // A Server Action is a plain HTTP endpoint: do not trust the TypeScript signature.
  if (typeof allow !== 'boolean') return { success: false, error: 'Invalid value.' };

  const { count } = await prisma.project.updateMany({ where: { id: projectId }, data: { allowAgentAnchorConfirm: allow } });
  if (count === 0) return { success: false, code: 'not-found', error: 'Project not found.' };

  revalidatePath('/', 'layout');
  return { success: true, data: { allowAgentAnchorConfirm: allow } };
});

/**
 * Lets agents reopen approved screens in this project, or not. Maintainers only, and only from
 * the web: no MCP tool writes this flag. Local installs always allow it, so the switch is refused
 * there rather than stored as a value nothing reads.
 */
export const updateAgentReopen = withUsage('updateAgentReopen', async (
  projectId: string,
  allow: boolean,
): Promise<ActionResult<{ allowAgentReopen: boolean }>> => {
  const auth = await tryAuthorize({ projectId }, ['maintainer']);
  if (!auth.ok) return { success: false, error: auth.error };
  // A Server Action is a plain HTTP endpoint: do not trust the TypeScript signature.
  if (typeof allow !== 'boolean') return { success: false, error: 'Invalid value.' };
  if (localModeEnabled()) return { success: false, error: 'Agents can always reopen screens on a local install.' };

  const { count } = await prisma.project.updateMany({ where: { id: projectId }, data: { allowAgentReopen: allow } });
  if (count === 0) return { success: false, code: 'not-found', error: 'Project not found.' };

  revalidatePath('/', 'layout');
  return { success: true, data: { allowAgentReopen: allow } };
});
