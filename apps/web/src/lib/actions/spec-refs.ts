'use server';

import { requireSession } from '@/lib/auth-guard';
import { tryAuthorize } from '@/lib/project-access';
import { withBasePath } from '@/lib/base-path';
import { prisma } from '@/lib/prisma';
import { loadProjectSpecGraph, loadSpecGraphInput, projectIdForRefKey } from '@/lib/spec-graph/load-graph';
import { withUsage } from '@/lib/usage/with-usage';
import {
  backlinksOf,
  listRefTargets,
  parseRefKey,
  refTargetPath,
  searchRefTargets as searchTargets,
  type RefKey,
  type SpecBacklink,
  type SpecRefTarget,
  type UiLocale,
} from '@screen-spec/shared';

type ActionResult<T> = { success: true; data: T } | { success: false; error: string };

export interface BacklinkDTO {
  from: SpecRefTarget;
  href: string;
  context: string;
  consumers?: { target: SpecRefTarget; href: string }[];
}

// Read-only, like listSharedSpecs: any project member may look at what references what.

async function contentLanguage(projectId: string, locale: string): Promise<string> {
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { languages: true, primaryLanguage: true } });
  if (!project) return locale;
  return project.languages.includes(locale) ? locale : project.primaryLanguage;
}

function toDTO(backlinks: SpecBacklink[], projectId: string, locale: UiLocale): BacklinkDTO[] {
  const href = (target: SpecRefTarget) => withBasePath(refTargetPath(target, { projectId, locale, surface: 'curate' }));
  return backlinks.map((b) => ({
    from: b.from,
    href: href(b.from),
    context: b.context,
    ...(b.consumers ? { consumers: b.consumers.map((target) => ({ target, href: href(target) })) } : {}),
  }));
}

// `screenId` is the screen being edited (curate), if any: its rule ranks first for a `BR-n` query.
export const searchRefTargets = withUsage('searchRefTargets', async (projectId: string, query: string, language: string, screenId?: string): Promise<ActionResult<SpecRefTarget[]>> => {
  const auth = await tryAuthorize({ projectId });
  if (!auth.ok) return { success: false, error: auth.error };
  const input = await loadSpecGraphInput(projectId);
  if (!input) return { success: false, error: 'Unknown project' };
  return { success: true, data: searchTargets(listRefTargets(input, language), query, { screenId }) };
});

export const getRefBacklinks = withUsage('getRefBacklinks', async (key: RefKey, locale: UiLocale): Promise<ActionResult<BacklinkDTO[]>> => {
  // Session first: signed-out callers must fail the same way for a real and an unknown key.
  await requireSession();
  const parsed = parseRefKey(key);
  const projectId = parsed ? await projectIdForRefKey(key) : null;
  if (!parsed || !projectId) return { success: true, data: [] };
  // An ungranted project answers exactly like an unknown key: an empty list, no oracle.
  if (!(await tryAuthorize({ projectId })).ok) return { success: true, data: [] };
  const loaded = await loadProjectSpecGraph(projectId);
  if (!loaded) return { success: true, data: [] };
  const language = await contentLanguage(projectId, locale);
  const edges = parsed.kind === 'screen' ? loaded.graph.incomingToScreen(parsed.id) : loaded.graph.incoming(key);
  return { success: true, data: toDTO(backlinksOf(loaded.graph, edges, language), projectId, locale) };
});

export const getIncomingRefs = withUsage('getIncomingRefs', async (keys: RefKey[], locale: UiLocale): Promise<ActionResult<BacklinkDTO[]>> => {
  await requireSession();
  const projectId = keys[0] ? await projectIdForRefKey(keys[0]) : null;
  if (!projectId) return { success: true, data: [] };
  if (!(await tryAuthorize({ projectId })).ok) return { success: true, data: [] };
  const loaded = await loadProjectSpecGraph(projectId);
  if (!loaded) return { success: true, data: [] };
  const language = await contentLanguage(projectId, locale);
  const deleted = new Set(keys);
  const edges = keys.flatMap((key) => loaded.graph.incoming(key)).filter((edge) => !deleted.has(edge.from));
  return { success: true, data: toDTO(backlinksOf(loaded.graph, edges, language), projectId, locale) };
});
