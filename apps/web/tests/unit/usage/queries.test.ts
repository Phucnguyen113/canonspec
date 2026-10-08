// Hai cái bẫy được khoá ở đây, cả hai đều cho ra con số TRÔNG hợp lý mà sai:
//  1. GROUP BY không bao giờ trả về thứ chưa có event -- nên "chưa ai dùng" phải suy ra từ
//     registry, không phải từ kết quả query. Đây đúng là câu hỏi user muốn trả lời.
//  2. Prisma _count: { actorId: true } đếm số DÒNG có actorId khác null, không phải số actor
//     KHÁC NHAU. Dùng nhầm thì hai lần gọi của cùng một người thành "2 người dùng".
import { beforeEach, describe, expect, it } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { getFeatureActors, getProjectBreakdown, getSurfaceBreakdown, getUserActivity, getUserBreakdown } = await import(
  '@/lib/usage/queries'
);
const { createTestProject, createTestScreen, createTestUser } = await import('../support/fixtures');
const { resetUnitTestDb } = await import('../support/reset-db');

const SINCE = new Date('2000-01-01');
const KNOWN = ['alpha', 'beta', 'gamma'];

async function seed(
  rows: Array<Partial<{ surface: string; name: string; outcome: string; actorId: string; projectId: string }>>,
) {
  await prisma.usageEvent.createMany({
    data: rows.map((row) => ({
      surface: row.surface ?? 'mcp_tool',
      name: row.name ?? 'alpha',
      outcome: row.outcome ?? 'ok',
      actorId: row.actorId ?? null,
      projectId: row.projectId ?? null,
    })),
  });
}

describe('getSurfaceBreakdown', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('liệt kê thứ chưa ai dùng, không bỏ sót nó', async () => {
    await seed([{ name: 'alpha' }]);

    const { used, unused } = await getSurfaceBreakdown('mcp_tool', KNOWN, SINCE);

    expect(used.map((row) => row.name)).toEqual(['alpha']);
    expect(unused.sort()).toEqual(['beta', 'gamma']);
  });

  it('đếm actor KHÁC NHAU, không phải số dòng', async () => {
    await seed([
      { name: 'alpha', actorId: 'u1' },
      { name: 'alpha', actorId: 'u1' },
      { name: 'alpha', actorId: 'u2' },
    ]);

    const { used } = await getSurfaceBreakdown('mcp_tool', KNOWN, SINCE);

    expect(used[0].calls).toBe(3);
    expect(used[0].actors).toBe(2);
  });

  it('tách outcome thành ba cột', async () => {
    await seed([
      { name: 'alpha', outcome: 'ok' },
      { name: 'alpha', outcome: 'business' },
      { name: 'alpha', outcome: 'business' },
      { name: 'alpha', outcome: 'internal' },
    ]);

    const { used } = await getSurfaceBreakdown('mcp_tool', KNOWN, SINCE);

    expect(used[0]).toMatchObject({ calls: 4, ok: 1, business: 2, internal: 1 });
  });

  it('sắp giảm dần theo số lượt gọi', async () => {
    await seed([{ name: 'beta' }, { name: 'alpha' }, { name: 'alpha' }]);

    const { used } = await getSurfaceBreakdown('mcp_tool', KNOWN, SINCE);

    expect(used.map((row) => row.name)).toEqual(['alpha', 'beta']);
  });

  it('bỏ qua event cũ hơn mốc thời gian', async () => {
    await seed([{ name: 'alpha' }]);
    await prisma.usageEvent.updateMany({ data: { createdAt: new Date('1999-01-01') } });

    const { used, unused } = await getSurfaceBreakdown('mcp_tool', KNOWN, SINCE);

    expect(used).toEqual([]);
    expect(unused.sort()).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('không trộn lẫn các surface với nhau', async () => {
    await prisma.usageEvent.create({
      data: { surface: 'page', name: 'alpha', outcome: 'ok' },
    });

    const { used } = await getSurfaceBreakdown('mcp_tool', KNOWN, SINCE);

    expect(used).toEqual([]);
  });
});

describe('getProjectBreakdown', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('kèm tên project và số screen', async () => {
    const project = await createTestProject();
    await createTestScreen(project.id);
    await seed([{ projectId: project.id }, { projectId: project.id }]);

    const [row] = await getProjectBreakdown(SINCE);

    expect(row).toMatchObject({ projectId: project.id, projectName: project.name, screenCount: 1, calls: 2 });
  });

  it('giữ lại event của project đã xoá, với tên null', async () => {
    await seed([{ projectId: 'project-đã-bốc-hơi' }]);

    const [row] = await getProjectBreakdown(SINCE);

    expect(row).toMatchObject({ projectId: 'project-đã-bốc-hơi', projectName: null, calls: 1 });
  });
});

// "Ai dùng" (2026-09-30): ba query dưới trả lời câu hỏi mà COUNT(DISTINCT "actorId") ở trên gộp
// mất. Cùng hai cái bẫy như getProjectBreakdown: không có FK, nên actorId trỏ tới user đã xoá
// phải SỐNG SÓT (user: null), và actorId null (trang signin) là một dòng riêng, không phải lỗi.
describe('getUserBreakdown', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('mỗi user một dòng, tách MCP với web, sắp giảm dần theo lượt', async () => {
    const alice = await createTestUser({ name: 'Alice' });
    const bob = await createTestUser({ name: 'Bob' });
    await seed([
      { actorId: bob.id },
      { actorId: alice.id, surface: 'mcp_tool' },
      { actorId: alice.id, surface: 'mcp_prompt' },
      { actorId: alice.id, surface: 'action' },
      { actorId: alice.id, surface: 'page' },
      { actorId: alice.id, surface: 'page' },
    ]);

    const { active } = await getUserBreakdown(SINCE);

    expect(active.map((row) => row.user?.name)).toEqual(['Alice', 'Bob']);
    expect(active[0]).toMatchObject({ actorId: alice.id, calls: 5, mcpCalls: 2, webCalls: 3 });
    expect(active[0].lastSeenAt).toBeInstanceOf(Date);
  });

  it('liệt kê user không hoạt động trong khoảng, kể cả người chỉ có event cũ', async () => {
    const active = await createTestUser({ name: 'Active' });
    const stale = await createTestUser({ name: 'Stale' });
    await createTestUser({ name: 'Never' });
    await seed([{ actorId: stale.id }]);
    await prisma.usageEvent.updateMany({ data: { createdAt: new Date('1999-01-01') } });
    await seed([{ actorId: active.id }]);

    const { inactive } = await getUserBreakdown(SINCE);

    expect(inactive.map((user) => user.name).sort()).toEqual(['Never', 'Stale']);
  });

  it('giữ dòng ẩn danh và dòng user đã xoá thay vì bỏ đi', async () => {
    await seed([{ actorId: undefined }, { actorId: 'user-đã-bốc-hơi' }]);

    const { active } = await getUserBreakdown(SINCE);

    expect(active).toHaveLength(2);
    expect(active.find((row) => row.actorId === null)).toMatchObject({ user: null, calls: 1 });
    expect(active.find((row) => row.actorId === 'user-đã-bốc-hơi')).toMatchObject({ user: null, calls: 1 });
  });
});

describe('getUserActivity', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('liệt kê từng thứ user đã dùng và các project đã chạm tới, chỉ của user đó', async () => {
    const alice = await createTestUser({ name: 'Alice' });
    const project = await createTestProject({ name: 'P1' });
    await seed([
      { actorId: alice.id, name: 'alpha', outcome: 'ok', projectId: project.id },
      { actorId: alice.id, name: 'alpha', outcome: 'business', projectId: project.id },
      { actorId: alice.id, surface: 'page', name: 'home' },
      { actorId: 'someone-else', name: 'beta', projectId: project.id },
    ]);

    const { user, features, projects } = await getUserActivity(alice.id, SINCE);

    expect(user?.name).toBe('Alice');
    expect(features).toHaveLength(2);
    expect(features[0]).toMatchObject({ surface: 'mcp_tool', name: 'alpha', calls: 2, ok: 1, business: 1, internal: 0 });
    expect(features[1]).toMatchObject({ surface: 'page', name: 'home', calls: 1 });
    expect(projects).toEqual([{ projectId: project.id, projectName: 'P1', calls: 2 }]);
  });

  it('user đã xoá vẫn xem được event, với user null', async () => {
    await seed([{ actorId: 'user-đã-bốc-hơi' }]);

    const { user, features } = await getUserActivity('user-đã-bốc-hơi', SINCE);

    expect(user).toBeNull();
    expect(features).toHaveLength(1);
  });
});

describe('getFeatureActors', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
  });

  it('liệt kê ai đã gọi đúng surface+name đó, mỗi người bao nhiêu lượt', async () => {
    const alice = await createTestUser({ name: 'Alice' });
    const bob = await createTestUser({ name: 'Bob' });
    await seed([
      { actorId: alice.id, name: 'alpha', outcome: 'ok' },
      { actorId: alice.id, name: 'alpha', outcome: 'internal' },
      { actorId: bob.id, name: 'alpha' },
      { actorId: bob.id, name: 'beta' },
      { actorId: bob.id, surface: 'page', name: 'alpha' },
    ]);

    const rows = await getFeatureActors('mcp_tool', 'alpha', SINCE);

    expect(rows.map((row) => row.user?.name)).toEqual(['Alice', 'Bob']);
    expect(rows[0]).toMatchObject({ actorId: alice.id, calls: 2, ok: 1, business: 0, internal: 1 });
    expect(rows[1]).toMatchObject({ actorId: bob.id, calls: 1 });
  });
});
