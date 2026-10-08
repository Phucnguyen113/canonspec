// makeToolGuard chưa có unit test nào (chỉ có tests/mcp/usage-events.test.ts qua transport
// thật, và pick-ids.test.ts cho riêng pickIds) -- trong khi outcome 'internal' là điều spec
// liệt kê phải test (danh sách test bắt buộc, 2026-09-08-usage-analytics) và đây là nhánh dễ
// hỏng nhất: nó vừa phải ghi đúng outcome, VỪA phải không để lộ nội dung lỗi thật (stack
// trace, message nội bộ) ra ngoài CallToolResult trả cho client. Không cần transport -- gọi
// thẳng makeToolGuard với một `fn` giả throw là đủ, đúng gợi ý review.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { SessionUser } from '@/lib/auth-guard';

const { prisma } = await import('@/lib/prisma');
const { makeToolGuard } = await import('@/lib/mcp/tool-guard');
const { resetUnitTestDb } = await import('../support/reset-db');

const ACTOR: SessionUser = { id: 'user-1', role: 'admin', githubLogin: 'octocat' };

describe('makeToolGuard', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    vi.restoreAllMocks();
  });

  it("trả về nguyên vẹn kết quả và ghi outcome 'ok' khi fn thành công", async () => {
    const guard = makeToolGuard(ACTOR);
    const result = await guard('list_projects', undefined, async () => ({
      content: [{ type: 'text', text: 'hi' }],
    }));

    expect(result).toEqual({ content: [{ type: 'text', text: 'hi' }] });

    const [row] = await prisma.usageEvent.findMany();
    expect(row).toMatchObject({ surface: 'mcp_tool', name: 'list_projects', outcome: 'ok', actorId: 'user-1' });
  });

  it("ghi outcome 'business' khi fn trả về isError:true mà KHÔNG throw", async () => {
    const guard = makeToolGuard(ACTOR);
    const errorResult: CallToolResult = { content: [{ type: 'text', text: 'forbidden' }], isError: true };
    const result = await guard('update_spec_item', undefined, async () => errorResult);

    expect(result).toBe(errorResult);

    const [row] = await prisma.usageEvent.findMany();
    expect(row).toMatchObject({ name: 'update_spec_item', outcome: 'business' });
  });

  it("khi fn throw: ghi outcome 'internal', trả về businessError('internal error') thay vì để lộ lỗi thật, và log console.error", async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const guard = makeToolGuard(ACTOR);

    const result = await guard('get_screen_spec', undefined, async () => {
      throw new Error('secret stack trace, connection string, whatever leaked here');
    });

    // Nửa trả về client: không phải throw (guard nuốt lỗi), và nội dung không chứa gì của lỗi
    // gốc -- đúng thông điệp chung chung businessError('internal error') định nghĩa.
    expect(result).toEqual({ content: [{ type: 'text', text: 'internal error' }], isError: true });

    // Nửa ghi lại: outcome phải là 'internal', không phải 'ok' hay 'business'.
    const [row] = await prisma.usageEvent.findMany();
    expect(row).toMatchObject({ surface: 'mcp_tool', name: 'get_screen_spec', outcome: 'internal', actorId: 'user-1' });

    // Guard cố tình console.error trên nhánh này (xem tool-guard.ts) -- xác nhận nó xảy ra,
    // và mock đã chặn nó khỏi làm bẩn output test thật.
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('[mcp:get_screen_spec]'), expect.any(Error));
  });

  it('ghi kèm projectId/screenId trích từ input khi fn throw', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const guard = makeToolGuard(ACTOR);

    await guard('create_section', { screenDbId: 'screen-1' }, async () => {
      throw new Error('boom');
    });

    const [row] = await prisma.usageEvent.findMany();
    expect(row).toMatchObject({ outcome: 'internal', screenId: 'screen-1', projectId: null });
  });
});
