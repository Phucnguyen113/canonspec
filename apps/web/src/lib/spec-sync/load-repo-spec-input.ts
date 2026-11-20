// Reads one project's whole spec for `canonspec sync` (2026-11-18-canonspec-sync) as the
// RepoSpecInput that render-repo-spec.ts turns into files. Everything is read in ONE
// repeatable-read transaction: the files are one snapshot of the spec, so a screen edited while
// the read is running must not leave half of it old and half new.
//
// Order is part of the contract: the renderer keeps input order for acceptance criteria, actors
// and flow steps, so this loader fixes it (by stored `order`, then by content -- never by id, an
// id would make the same spec render differently after a restore).
import 'server-only';
import { toScreenSlug, type LocMap, type RepoChangeRequest, type RepoSpecInput } from '@canonspec/shared';
import { changeRequestAnnotations, changeRequestDetail, type ChangeRequestMemberDetail } from '@/lib/change-request/read';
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
  const snapshot = await client.$transaction(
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

      // The marks on the subjects an open CR holds, read inside the snapshot.
      const [screenMarks, flowMarks, sharedMarks, overviewMarks] = await Promise.all([
        changeRequestAnnotations(tx, 'screen', project.screens.map((s) => s.id)),
        changeRequestAnnotations(tx, 'flow', flows.map((f) => f.id)),
        changeRequestAnnotations(tx, 'shared_spec', sharedSpecs.map((s) => s.id)),
        changeRequestAnnotations(tx, 'overview', project.overview ? [project.overview.id] : []),
      ]);
      const mark = (marks: Awaited<ReturnType<typeof changeRequestAnnotations>>, id: string) => {
        const a = marks.get(id);
        return a ? { changeRequest: { code: a.code, status: a.status, ...(a.planned ? { planned: true as const } : {}) } } : {};
      };
      for (const flow of flows) Object.assign(flow, mark(flowMarks, flow.id));
      for (const spec of sharedSpecs) Object.assign(spec, mark(sharedMarks, spec.id));
      if (overview && project.overview) Object.assign(overview, mark(overviewMarks, project.overview.id));
      for (const screen of screens) Object.assign(screen, mark(screenMarks, screen.spec.screen.id));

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
  if (!snapshot) return null;

  // Every CR of the project, in any status. Loaded after the snapshot transaction: the CR timeline
  // and diffs are read through the global client (changeRequestDetail), so they were never part of
  // the snapshot, and a long CR history must not count against the transaction's timeout. A CR that
  // moves during the sync only makes the files reflect it a moment later; the next sync fixes it.
  const crRows = await client.changeRequest.findMany({
    where: { projectId },
    orderBy: { number: 'asc' },
    select: { id: true, number: true, createdById: true, scopeApprovedById: true, scopeApprovedAt: true, closedById: true, closedAt: true, createdAt: true },
  });
  const userIds = [...new Set(crRows.flatMap((r) => [r.createdById, r.scopeApprovedById, r.closedById]).filter((id): id is string => !!id))];
  const users = await client.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } });
  const userName = (id: string | null) => (id ? (users.find((u) => u.id === id)?.name ?? null) : null);
  const changeRequests: RepoChangeRequest[] = [];
  for (const row of crRows) {
    const detail = await changeRequestDetail(row.id);
    if (!detail) continue;
    changeRequests.push({
      number: row.number,
      code: detail.code,
      title: detail.title,
      reason: detail.reason,
      status: detail.status,
      kind: detail.kind,
      createdByName: userName(row.createdById),
      createdAt: row.createdAt.toISOString(),
      scopeApprovedByName: userName(row.scopeApprovedById),
      scopeApprovedAt: row.scopeApprovedAt?.toISOString() ?? null,
      closedByName: userName(row.closedById),
      closedAt: row.closedAt?.toISOString() ?? null,
      members: (detail.members as ChangeRequestMemberDetail[]).map((m) => ({
        kind: m.kind,
        code: m.targetCode,
        name: m.targetName,
        isNew: m.isNew,
        ...(m.screenDiff ? { diff: { added: m.screenDiff.added, changed: m.screenDiff.changed, removed: m.screenDiff.removed } } : {}),
      })),
      events: detail.events.map((e) => ({ action: e.action, actorName: e.actorName, via: e.via, at: e.createdAt, note: e.note })),
    });
  }
  return { input: { changeRequests, ...snapshot.input }, folderName: snapshot.folderName };
}
