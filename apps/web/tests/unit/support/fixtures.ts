// Minimal row-factory helpers for the core-unit harness (2026-08-27-mcp-write-tools, phase 2).
// Every core test needs some subset of User/Project/Screen/Section/Node/Spec -- these wrap the
// real Prisma client (not `pg`, unlike the Playwright MCP harness -- see vitest.config.ts's
// header for why this harness CAN use it directly) so ids come from the schema's own
// `@default(cuid())` rather than hand-picked fixture strings.
import { prisma } from '@/lib/prisma';
import type { Loc, LocMap } from '@canonspec/shared';

export function loc(text: string): Loc {
  return { vi: text, en: text, ja: text };
}

// Access grants mirror the phase-1 migration backfill: a global editor/reviewer holds that
// role on every project. Doing it here, in both directions (a new user gets every existing
// project, a new project gets every existing editor/reviewer), keeps the hundreds of tests
// written before per-project access meaning exactly what they meant, whatever order they
// create rows in. Access tests opt out with `grantExisting: false` and grant explicitly.
function legacyGrantRoles(role: string): string[] | null {
  return role === 'editor' || role === 'reviewer' ? [role] : null;
}

export async function createTestUser(overrides: { role?: string; name?: string; githubLogin?: string; grantExisting?: boolean } = {}) {
  const user = await prisma.user.create({
    data: { name: overrides.name ?? 'Test User', role: overrides.role ?? 'editor', githubLogin: overrides.githubLogin },
  });
  const roles = legacyGrantRoles(user.role);
  if (roles && overrides.grantExisting !== false) {
    const projects = await prisma.project.findMany({ select: { id: true } });
    if (projects.length > 0) {
      await prisma.projectMemberGrant.createMany({ data: projects.map((p) => ({ projectId: p.id, userId: user.id, roles })), skipDuplicates: true });
    }
  }
  return user;
}

export async function createTestProject(overrides: { name?: string; grantExisting?: boolean } = {}) {
  const project = await prisma.project.create({ data: { name: overrides.name ?? 'Test Project' } });
  if (overrides.grantExisting !== false) {
    const users = await prisma.user.findMany({ where: { role: { in: ['editor', 'reviewer'] } }, select: { id: true, role: true } });
    if (users.length > 0) {
      await prisma.projectMemberGrant.createMany({ data: users.map((u) => ({ projectId: project.id, userId: u.id, roles: [u.role] })), skipDuplicates: true });
    }
  }
  return project;
}

/** Sets a user's direct grant on a project (creates or replaces). `[]` = viewer only. */
export async function grantProject(userId: string, projectId: string, roles: string[]): Promise<void> {
  await prisma.projectMemberGrant.upsert({
    where: { projectId_userId: { projectId, userId } },
    create: { projectId, userId, roles },
    update: { roles },
  });
}

/** Removes a user's direct grant on a project, if any. */
export async function revokeProject(userId: string, projectId: string): Promise<void> {
  await prisma.projectMemberGrant.deleteMany({ where: { projectId, userId } });
}

export async function createTestScreen(projectId: string, overrides: { screenId?: string; name?: string; status?: string } = {}) {
  return prisma.screen.create({
    data: {
      projectId,
      screenId: overrides.screenId ?? `SCR-${Math.random().toString(36).slice(2, 8)}`,
      name: overrides.name ?? 'Test Screen',
      status: overrides.status ?? 'draft',
    },
  });
}

export async function createTestSection(screenId: string, overrides: { code?: string; name?: Loc; order?: number } = {}) {
  return prisma.section.create({
    data: {
      screenId,
      code: overrides.code ?? 'S1',
      name: (overrides.name ?? loc('Section')) as unknown as object,
      order: overrides.order ?? 0,
    },
  });
}

export async function createTestNode(
  screenId: string,
  overrides: {
    sectionId?: string | null;
    itemName?: LocMap;
    itemType?: string;
    status?: string;
    include?: boolean;
    badgeNumber?: number;
    ruleNumber?: number | null;
    zOrder?: number;
    designId?: string | null;
    bbox?: { x: number; y: number; w: number; h: number } | null;
    anchorStatus?: string;
    specScope?: string;
    figmaComponentId?: string | null;
    figmaNodeId?: string | null;
  } = {},
) {
  return prisma.node.create({
    data: {
      screenId,
      sectionId: overrides.sectionId ?? null,
      itemName: (overrides.itemName ?? loc('Item')) as unknown as object,
      itemType: overrides.itemType ?? 'Text',
      status: overrides.status ?? 'draft',
      include: overrides.include ?? true,
      badgeNumber: overrides.badgeNumber ?? 1,
      ruleNumber: overrides.ruleNumber ?? null,
      zOrder: overrides.zOrder ?? 1,
      designId: overrides.designId ?? null,
      bbox: overrides.bbox ?? undefined,
      anchorStatus: overrides.anchorStatus ?? 'none',
      specScope: overrides.specScope ?? 'node',
      figmaComponentId: overrides.figmaComponentId ?? null,
      figmaNodeId: overrides.figmaNodeId ?? null,
    },
  });
}

export async function createTestDesign(screenId: string, overrides: { label?: string; width?: number; height?: number; source?: 'figma' | 'html' | 'image' } = {}) {
  return prisma.design.create({
    data: {
      screenId,
      ...(overrides.source ? { source: overrides.source } : {}),
      label: overrides.label ?? 'Design',
      order: 0,
      backgroundImage: '/api/test/background.png',
      width: overrides.width ?? 400,
      height: overrides.height ?? 800,
    },
  });
}

export async function createTestFigmaSnapshot(designId: string, overrides: { poolVersion?: Date; withoutFigmaRef?: boolean } = {}) {
  return prisma.figmaSnapshot.create({
    data: {
      designId,
      fileKey: overrides.withoutFigmaRef ? null : 'test-file-key',
      frameNodeId: overrides.withoutFigmaRef ? null : 'test-frame-node',
      poolVersion: overrides.poolVersion ?? new Date('2026-01-01T00:00:00.000Z'),
    },
  });
}

export async function createTestSpec(
  nodeId: string,
  overrides: { required?: boolean; min?: string | null; max?: string | null; default?: string | null; formatPlaceholder?: string | null; logic?: Loc } = {},
) {
  return prisma.spec.create({
    data: {
      nodeId,
      required: overrides.required ?? false,
      min: overrides.min ?? null,
      max: overrides.max ?? null,
      default: overrides.default ?? null,
      formatPlaceholder: overrides.formatPlaceholder ?? null,
      logic: (overrides.logic ?? loc('')) as unknown as object,
    },
  });
}

export async function createTestSharedSpec(projectId: string, overrides: { code?: string; name?: string; logic?: Loc } = {}) {
  return prisma.sharedSpec.create({
    data: {
      projectId,
      code: overrides.code ?? `CS-${Math.random().toString(36).slice(2, 8)}`,
      name: overrides.name ?? 'Shared Spec',
      logic: (overrides.logic ?? loc('Shared logic text')) as unknown as object,
    },
  });
}

/** Minimal SessionUser (auth-guard.ts's shape) for calling a core directly, bypassing the
 * real auth flow -- coarse role gating (requireRole) lives in the UI wrapper, not the core, so
 * core tests supply an actor object directly. */
export function actorFor(user: { id: string; role: string }) {
  return { id: user.id, role: user.role, githubLogin: null };
}

/** A team with the given leads and plain members (ids of existing users). */
export async function createTestTeam(overrides: { name?: string; leadIds?: string[]; memberIds?: string[] } = {}) {
  const team = await prisma.team.create({ data: { name: overrides.name ?? `Team ${Math.random().toString(36).slice(2, 8)}` } });
  const rows = [
    ...(overrides.leadIds ?? []).map((userId) => ({ teamId: team.id, userId, isLead: true })),
    ...(overrides.memberIds ?? []).map((userId) => ({ teamId: team.id, userId, isLead: false })),
  ];
  if (rows.length > 0) await prisma.teamMember.createMany({ data: rows });
  return team;
}

/** Sets a team's grant on a project (creates or replaces). `[]` = viewer only. */
export async function grantTeam(projectId: string, teamId: string, roles: string[]): Promise<void> {
  await prisma.projectTeamGrant.upsert({
    where: { projectId_teamId: { projectId, teamId } },
    create: { projectId, teamId, roles },
    update: { roles },
  });
}

export async function createTestOverview(projectId: string, overrides: { body?: LocMap; status?: string } = {}) {
  return prisma.projectOverview.create({
    data: { projectId, body: (overrides.body ?? loc('Overview')) as unknown as object, status: overrides.status ?? 'draft' },
  });
}

export async function createTestActor(overviewId: string, overrides: { name?: LocMap; order?: number } = {}) {
  return prisma.actor.create({
    data: { overviewId, name: (overrides.name ?? loc('Customer')) as unknown as object, order: overrides.order ?? 0 },
  });
}

export async function createTestFlow(projectId: string, overrides: { code?: string; name?: LocMap; purpose?: LocMap; status?: string; order?: number } = {}) {
  return prisma.flow.create({
    data: {
      projectId,
      code: overrides.code ?? `FL-${Math.random().toString(36).slice(2, 6)}`,
      name: (overrides.name ?? loc('Flow')) as unknown as object,
      purpose: (overrides.purpose ?? loc('Purpose')) as unknown as object,
      status: overrides.status ?? 'draft',
      order: overrides.order ?? 0,
    },
  });
}

export async function createTestFlowStep(
  flowId: string,
  overrides: { order?: number; screenId?: string | null; designId?: string | null; title?: LocMap | null; actorIds?: string[]; note?: LocMap; targetLabel?: string | null } = {},
) {
  return prisma.flowStep.create({
    data: {
      flowId,
      order: overrides.order ?? 0,
      screenId: overrides.screenId ?? null,
      designId: overrides.designId ?? null,
      title: overrides.title === undefined || overrides.title === null ? undefined : (overrides.title as unknown as object),
      ...(overrides.actorIds?.length ? { actors: { create: overrides.actorIds.map((actorId) => ({ actorId })) } } : {}),
      targetLabel: overrides.targetLabel ?? null,
      note: (overrides.note ?? loc('Note')) as unknown as object,
    },
  });
}

// Builds a screen with one node per entry: `written` puts a Spec row (with primary-language
// name+logic) on it, `confirmed` sets anchorStatus so the item also counts as complete. A
// screen built from `[{ written: true, confirmed: true }]` is 'ready'; anything short of that
// on every item is 'needs-ack' (or 'blocked' if nothing is written at all).
export async function screenWith(items: Array<{ written: boolean; confirmed: boolean }>) {
  const project = await createTestProject();
  const screen = await createTestScreen(project.id, { status: 'draft' });
  // A design, so anchors count: on a screen with none (code-first) no anchor is owed.
  await createTestDesign(screen.id);
  const section = await prisma.section.create({
    data: { screenId: screen.id, code: 'S1', name: loc('S') as unknown as object, order: 0 },
  });
  let badge = 1;
  for (const it of items) {
    const node = await createTestNode(screen.id, {
      badgeNumber: badge++,
      sectionId: section.id,
      anchorStatus: it.confirmed ? 'confirmed' : 'none',
    });
    if (it.written) {
      await prisma.spec.create({ data: { nodeId: node.id, required: false, logic: loc('rule') as unknown as object } });
    }
  }
  return screen;
}
