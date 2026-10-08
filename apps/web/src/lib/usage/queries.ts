// Truy vấn tổng hợp cho /admin/usage (2026-09-08-usage-analytics). Tách khỏi page.tsx để test
// được mà không cần render React.
import 'server-only';
import { prisma } from '@/lib/prisma';
import type { UsageSurface } from '@/lib/usage/record';

export type UsageRow = {
  name: string;
  calls: number;
  actors: number;
  ok: number;
  business: number;
  internal: number;
};

export type SurfaceBreakdown = {
  /** Có ít nhất một lượt dùng trong khoảng, sắp giảm dần theo `calls`. */
  used: UsageRow[];
  /** Có trong registry nhưng KHÔNG có event nào trong khoảng. Nửa sau của câu hỏi. */
  unused: string[];
};

/**
 * `$queryRaw`, không phải `groupBy`, vì `unique actors` cần COUNT(DISTINCT …) mà Prisma
 * `groupBy` không có. `_count: { actorId: true }` TRÔNG như đúng nhưng đếm số DÒNG có actorId
 * khác null -- hai lần gọi của cùng một người sẽ thành "2 người dùng".
 */
export async function getSurfaceBreakdown(
  surface: UsageSurface,
  knownNames: readonly string[],
  since: Date,
): Promise<SurfaceBreakdown> {
  const rows = await prisma.$queryRaw<
    Array<{ name: string; calls: bigint; actors: bigint; ok: bigint; business: bigint; internal: bigint }>
  >`
    SELECT
      name,
      COUNT(*)                                             AS calls,
      COUNT(DISTINCT "actorId")                            AS actors,
      COUNT(*) FILTER (WHERE outcome = 'ok')               AS ok,
      COUNT(*) FILTER (WHERE outcome = 'business')         AS business,
      COUNT(*) FILTER (WHERE outcome = 'internal')         AS internal
    FROM "UsageEvent"
    WHERE surface = ${surface} AND "createdAt" >= ${since}
    GROUP BY name
    ORDER BY calls DESC, name ASC
  `;

  // bigint -> number: COUNT của Postgres về là bigint, và React không render được bigint.
  const used = rows.map((row) => ({
    name: row.name,
    calls: Number(row.calls),
    actors: Number(row.actors),
    ok: Number(row.ok),
    business: Number(row.business),
    internal: Number(row.internal),
  }));

  // Đây là chỗ registry kiếm sống: query trên KHÔNG BAO GIỜ trả về một tên chưa có event, nên
  // "chưa ai dùng" chỉ suy ra được bằng cách trừ khỏi danh sách đã biết.
  const seen = new Set(used.map((row) => row.name));
  const unused = knownNames.filter((name) => !seen.has(name));

  return { used, unused };
}

export type ProjectUsageRow = {
  projectId: string;
  /** null = project đã bị xoá. Event vẫn giữ lại -- xem comment "không có FK" trong schema. */
  projectName: string | null;
  screenCount: number;
  calls: number;
};

export async function getProjectBreakdown(since: Date): Promise<ProjectUsageRow[]> {
  const rows = await prisma.$queryRaw<Array<{ projectId: string; calls: bigint }>>`
    SELECT "projectId", COUNT(*) AS calls
    FROM "UsageEvent"
    WHERE "projectId" IS NOT NULL AND "createdAt" >= ${since}
    GROUP BY "projectId"
    ORDER BY calls DESC, "projectId" ASC
  `;

  // Query thứ hai chứ không phải JOIN: không có FK nên Prisma không include được, và một
  // projectId trỏ tới hàng đã xoá phải SỐNG SÓT chứ không bị JOIN loại đi.
  const projects = await prisma.project.findMany({
    where: { id: { in: rows.map((row) => row.projectId) } },
    select: { id: true, name: true, _count: { select: { screens: true } } },
  });
  const byId = new Map(projects.map((project) => [project.id, project]));

  return rows.map((row) => ({
    projectId: row.projectId,
    projectName: byId.get(row.projectId)?.name ?? null,
    screenCount: byId.get(row.projectId)?._count.screens ?? 0,
    calls: Number(row.calls),
  }));
}

// ---------------------------------------------------------------------------------------------
// "Ai dùng" (2026-09-30). Ba query dưới trả lời câu hỏi mà cột `actors` ở trên gộp mất: đằng sau
// con số đó là NHỮNG AI. Cùng quy tắc với getProjectBreakdown: không có FK nên tên user lấy bằng
// query thứ hai, và một actorId trỏ tới user đã xoá phải sống sót với `user: null`.
// ---------------------------------------------------------------------------------------------

export type UsageActor = {
  id: string;
  name: string | null;
  githubLogin: string | null;
  email: string | null;
};

const ACTOR_SELECT = { id: true, name: true, githubLogin: true, email: true } as const;

async function loadActors(ids: ReadonlyArray<string | null>): Promise<Map<string, UsageActor>> {
  const wanted = ids.filter((id): id is string => id !== null);
  if (wanted.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: ACTOR_SELECT });
  return new Map(users.map((user) => [user.id, user]));
}

export type UserUsageRow = {
  /** null = event không có actor (trang signin). */
  actorId: string | null;
  /** null khi actorId null (ẩn danh) HOẶC khi user đã bị xoá -- phân biệt bằng actorId. */
  user: UsageActor | null;
  calls: number;
  /** mcp_tool + mcp_prompt: dùng qua agent. */
  mcpCalls: number;
  /** action + page: dùng qua giao diện web. */
  webCalls: number;
  lastSeenAt: Date;
};

export type UserBreakdown = {
  /** Có ít nhất một event trong khoảng, sắp giảm dần theo `calls`. */
  active: UserUsageRow[];
  /** User có tài khoản nhưng KHÔNG có event nào trong khoảng -- cùng vai trò khối `unused`. */
  inactive: UsageActor[];
};

export async function getUserBreakdown(since: Date): Promise<UserBreakdown> {
  const rows = await prisma.$queryRaw<
    Array<{ actorId: string | null; calls: bigint; mcpCalls: bigint; webCalls: bigint; lastSeenAt: Date }>
  >`
    SELECT
      "actorId",
      COUNT(*)                                                      AS calls,
      COUNT(*) FILTER (WHERE surface IN ('mcp_tool', 'mcp_prompt')) AS "mcpCalls",
      COUNT(*) FILTER (WHERE surface IN ('action', 'page'))         AS "webCalls",
      MAX("createdAt")                                              AS "lastSeenAt"
    FROM "UsageEvent"
    WHERE "createdAt" >= ${since}
    GROUP BY "actorId"
    ORDER BY calls DESC, "actorId" ASC
  `;

  const seen = new Set(rows.map((row) => row.actorId));
  const [actors, inactive] = await Promise.all([
    loadActors(rows.map((row) => row.actorId)),
    // Giống `unused` của getSurfaceBreakdown: GROUP BY không bao giờ trả về người chưa có event,
    // nên "ai không dùng" chỉ suy ra được bằng cách trừ khỏi bảng User.
    prisma.user.findMany({
      where: { id: { notIn: [...seen].filter((id): id is string => id !== null) } },
      orderBy: [{ githubLogin: 'asc' }, { name: 'asc' }],
      select: ACTOR_SELECT,
    }),
  ]);

  return {
    active: rows.map((row) => ({
      actorId: row.actorId,
      user: row.actorId ? (actors.get(row.actorId) ?? null) : null,
      calls: Number(row.calls),
      mcpCalls: Number(row.mcpCalls),
      webCalls: Number(row.webCalls),
      lastSeenAt: row.lastSeenAt,
    })),
    inactive,
  };
}

export type UserFeatureRow = {
  surface: UsageSurface;
  name: string;
  calls: number;
  ok: number;
  business: number;
  internal: number;
  lastSeenAt: Date;
};

export type UserProjectRow = {
  projectId: string;
  /** null = project đã bị xoá. */
  projectName: string | null;
  calls: number;
};

export type UserActivity = {
  /** null = user đã bị xoá nhưng event của họ vẫn còn. */
  user: UsageActor | null;
  features: UserFeatureRow[];
  projects: UserProjectRow[];
};

export async function getUserActivity(actorId: string, since: Date): Promise<UserActivity> {
  const [features, projectRows, actors] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        surface: UsageSurface;
        name: string;
        calls: bigint;
        ok: bigint;
        business: bigint;
        internal: bigint;
        lastSeenAt: Date;
      }>
    >`
      SELECT
        surface,
        name,
        COUNT(*)                                     AS calls,
        COUNT(*) FILTER (WHERE outcome = 'ok')       AS ok,
        COUNT(*) FILTER (WHERE outcome = 'business') AS business,
        COUNT(*) FILTER (WHERE outcome = 'internal') AS internal,
        MAX("createdAt")                             AS "lastSeenAt"
      FROM "UsageEvent"
      WHERE "actorId" = ${actorId} AND "createdAt" >= ${since}
      GROUP BY surface, name
      ORDER BY calls DESC, surface ASC, name ASC
    `,
    prisma.$queryRaw<Array<{ projectId: string; calls: bigint }>>`
      SELECT "projectId", COUNT(*) AS calls
      FROM "UsageEvent"
      WHERE "actorId" = ${actorId} AND "projectId" IS NOT NULL AND "createdAt" >= ${since}
      GROUP BY "projectId"
      ORDER BY calls DESC, "projectId" ASC
    `,
    loadActors([actorId]),
  ]);

  const projects = await prisma.project.findMany({
    where: { id: { in: projectRows.map((row) => row.projectId) } },
    select: { id: true, name: true },
  });
  const projectNames = new Map(projects.map((project) => [project.id, project.name]));

  return {
    user: actors.get(actorId) ?? null,
    features: features.map((row) => ({
      surface: row.surface,
      name: row.name,
      calls: Number(row.calls),
      ok: Number(row.ok),
      business: Number(row.business),
      internal: Number(row.internal),
      lastSeenAt: row.lastSeenAt,
    })),
    projects: projectRows.map((row) => ({
      projectId: row.projectId,
      projectName: projectNames.get(row.projectId) ?? null,
      calls: Number(row.calls),
    })),
  };
}

export type FeatureActorRow = {
  actorId: string | null;
  user: UsageActor | null;
  calls: number;
  ok: number;
  business: number;
  internal: number;
  lastSeenAt: Date;
};

export async function getFeatureActors(surface: UsageSurface, name: string, since: Date): Promise<FeatureActorRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{ actorId: string | null; calls: bigint; ok: bigint; business: bigint; internal: bigint; lastSeenAt: Date }>
  >`
    SELECT
      "actorId",
      COUNT(*)                                     AS calls,
      COUNT(*) FILTER (WHERE outcome = 'ok')       AS ok,
      COUNT(*) FILTER (WHERE outcome = 'business') AS business,
      COUNT(*) FILTER (WHERE outcome = 'internal') AS internal,
      MAX("createdAt")                             AS "lastSeenAt"
    FROM "UsageEvent"
    WHERE surface = ${surface} AND name = ${name} AND "createdAt" >= ${since}
    GROUP BY "actorId"
    ORDER BY calls DESC, "actorId" ASC
  `;

  const actors = await loadActors(rows.map((row) => row.actorId));

  return rows.map((row) => ({
    actorId: row.actorId,
    user: row.actorId ? (actors.get(row.actorId) ?? null) : null,
    calls: Number(row.calls),
    ok: Number(row.ok),
    business: Number(row.business),
    internal: Number(row.internal),
    lastSeenAt: row.lastSeenAt,
  }));
}
