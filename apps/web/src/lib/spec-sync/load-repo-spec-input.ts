// Reads one project's whole spec for `canonspec sync` (2026-11-18-canonspec-sync) as the
// RepoSpecInput that render-repo-spec.ts turns into files. Everything is read in ONE
// repeatable-read transaction: the files are one snapshot of the spec, so a screen edited while
// the read is running must not leave half of it old and half new.
//
// Order is part of the contract: the renderer keeps input order for acceptance criteria, actors
// and flow steps, so this loader fixes it (by stored `order`, then by content -- never by id, an
// id would make the same spec render differently after a restore).
import 'server-only';
import { toScreenSlug, type LocMap, type RepoSpecInput } from '@canonspec/shared';
import { buildAgentSpecInput } from '@/lib/agent-spec/build-input';
import { prisma, type PrismaClientExtended } from '@/lib/prisma';

/** Code-unit comparison (not localeCompare): the same bytes sort the same on every machine. */
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedIds(ids: string[]): string[] {
  return [...ids].sort(cmp);
}

// A name with no ASCII letters or digits (e.g. Japanese) slugs to the generic 'screen' fallback;
// 'project' reads better for a project folder.
export function projectFolderName(name: string): string {
  const slug = toScreenSlug(name);
  return slug === toScreenSlug('') ? 'project' : slug;
}

export async function loadRepoSpecInput(
  projectId: string,
  client: PrismaClientExtended = prisma,
): Promise<{ input: RepoSpecInput; folderName: string } | null> {
  return client.$transaction(
    async (tx) => {
      const project = await tx.project.findUnique({
        where: { id: projectId },
        include: {
          overview: { include: { actors: true } },
          sharedSpecs: true,
          flows: { include: { steps: { include: { actors: true }, orderBy: { order: 'asc' } } } },
          screens: { select: { id: true, screenId: true } },
        },
      });
      if (!project) return null;

      const overview: RepoSpecInput['overview'] = project.overview
        ? {
            body: project.overview.body as unknown as LocMap,
            status: project.overview.status,
            actors: project.overview.actors
              .map((actor) => ({
                order: actor.order,
                id: actor.id,
                name: actor.name as unknown as LocMap,
                description: actor.description as unknown as LocMap,
              }))
              .sort(
                (a, b) =>
                  a.order - b.order ||
                  cmp(JSON.stringify(a.name), JSON.stringify(b.name)) ||
                  cmp(JSON.stringify(a.description), JSON.stringify(b.description)),
              )
              .map(({ id, name, description }) => ({ id, name, description })),
          }
        : null;

      const sharedSpecs: RepoSpecInput['sharedSpecs'] = project.sharedSpecs
        .map((s) => ({ id: s.id, code: s.code, name: s.name, logic: s.logic as unknown as LocMap }))
        .sort((a, b) => cmp(a.code, b.code));

      const flows: RepoSpecInput['flows'] = project.flows
        .map((flow) => ({
          id: flow.id,
          code: flow.code,
          name: flow.name as unknown as LocMap,
          purpose: flow.purpose as unknown as LocMap,
          status: flow.status,
          steps: [...flow.steps]
            .sort((a, b) => a.order - b.order)
            .map((step) => ({
              screenId: step.screenId,
              title: step.title as unknown as LocMap | null,
              targetLabel: step.targetLabel,
              note: step.note as unknown as LocMap,
              actorIds: sortedIds(step.actors.map((link) => link.actorId)),
            })),
        }))
        .sort((a, b) => cmp(a.code, b.code));

      const screens: RepoSpecInput['screens'] = [];
      for (const { id } of [...project.screens].sort((a, b) => cmp(a.screenId, b.screenId))) {
        const spec = await buildAgentSpecInput(id, tx);
        if (!spec) continue;
        const [fixture, acs] = await Promise.all([
          tx.screenFixture.findUnique({ where: { screenId: id } }),
          tx.acceptanceCriterion.findMany({
            where: { screenId: id },
            include: { targets: true },
            orderBy: [{ order: 'asc' }, { number: 'asc' }],
          }),
        ]);
        screens.push({
          spec,
          fixture: fixture?.body ?? null,
          acceptanceCriteria: acs.map((ac) => ({
            number: ac.number,
            given: ac.given,
            when: ac.when,
            then: ac.then,
            verify: ac.verify,
            status: ac.status,
            targetNodeIds: sortedIds(ac.targets.map((t) => t.nodeId)),
          })),
        });
      }
      screens.sort((a, b) => cmp(a.spec.screen.screenCode, b.spec.screen.screenCode));

      return {
        input: {
          project: { name: project.name, primaryLanguage: project.primaryLanguage, languages: project.languages },
          overview,
          sharedSpecs,
          flows,
          screens,
        },
        folderName: projectFolderName(project.name),
      };
    },
    { isolationLevel: 'RepeatableRead', timeout: 60_000 },
  );
}
