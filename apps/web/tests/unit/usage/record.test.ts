// Tính chất số một của cả hệ thống analytics: nó hỏng thì phải hỏng âm thầm. Một INSERT
// thất bại không bao giờ được phép biến một lời gọi MCP thành công thành lỗi -- không có
// test này, telemetry có thể làm sập chính thứ nó đo.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { prisma } = await import('@/lib/prisma');
const { recordUsage } = await import('@/lib/usage/record');
const { resetUnitTestDb } = await import('../support/reset-db');

describe('recordUsage', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    vi.restoreAllMocks();
  });

  it('ghi đúng từng cột', async () => {
    await recordUsage({
      surface: 'mcp_tool',
      name: 'get_screen_spec',
      outcome: 'ok',
      actorId: 'user-1',
      projectId: 'proj-1',
      screenId: 'screen-1',
    });

    const rows = await prisma.usageEvent.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      surface: 'mcp_tool',
      name: 'get_screen_spec',
      outcome: 'ok',
      actorId: 'user-1',
      projectId: 'proj-1',
      screenId: 'screen-1',
    });
  });

  it('để null cho các id không được truyền', async () => {
    await recordUsage({ surface: 'page', name: 'signin', outcome: 'ok' });

    const [row] = await prisma.usageEvent.findMany();
    expect(row.actorId).toBeNull();
    expect(row.projectId).toBeNull();
    expect(row.screenId).toBeNull();
  });

  it('nuốt lỗi ghi thay vì throw', async () => {
    vi.spyOn(prisma.usageEvent, 'create').mockRejectedValue(new Error('db is on fire'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      recordUsage({ surface: 'mcp_tool', name: 'list_projects', outcome: 'ok' }),
    ).resolves.toBeUndefined();

    expect(consoleError).toHaveBeenCalled();
  });
});
