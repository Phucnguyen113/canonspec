// Wrapper phải TRONG SUỐT: giá trị trả về đi qua nguyên vẹn, lỗi vẫn ném ra như cũ (Server
// Action nào cũng có người gọi ở client đang bắt lỗi đó). Nó chỉ được thêm đúng một tác dụng
// phụ, và tác dụng phụ đó không bao giờ được đổi cái gì chảy qua.
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Ref có thể đổi giữa các test thay vì spyOn lên một module đã bị vi.mock -- đúng lối
// tests/unit/actions/project-settings.test.ts đang dùng, và tránh việc trộn hai cơ chế mock.
const sessionRef: { current: { id: string; role: string; githubLogin: string | null } | null } = {
  current: null,
};

vi.mock('@/lib/auth-guard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth-guard')>()),
  getOptionalSession: async () => sessionRef.current,
}));

const { prisma } = await import('@/lib/prisma');
const { withUsage } = await import('@/lib/usage/with-usage');
const { resetUnitTestDb } = await import('../support/reset-db');

describe('withUsage', () => {
  beforeEach(async () => {
    await resetUnitTestDb();
    sessionRef.current = { id: 'user-1', role: 'admin', githubLogin: null };
  });

  it('trả về nguyên vẹn giá trị của hàm gốc và ghi outcome ok', async () => {
    const wrapped = withUsage('demoAction', async (a: number, b: number) => ({ sum: a + b }));

    await expect(wrapped(2, 3)).resolves.toEqual({ sum: 5 });

    const rows = await prisma.usageEvent.findMany();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ surface: 'action', name: 'demoAction', outcome: 'ok', actorId: 'user-1' });
    expect(row.projectId).toBeNull();
  });

  it('ném lại lỗi của hàm gốc và ghi outcome internal', async () => {
    const wrapped = withUsage('boomAction', async () => {
      throw new Error('boom');
    });

    await expect(wrapped()).rejects.toThrow('boom');

    const rows = await prisma.usageEvent.findMany();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ name: 'boomAction', outcome: 'internal' });
  });

  it('ghi outcome ok và vẫn ném lại khi hàm gốc gọi redirect() -- redirect không phải lỗi', async () => {
    // redirect() (next/navigation) hoạt động bằng cách THROW; đây là cách createScreen
    // (screens.ts) kết thúc mỗi lần thành công. Dựng throw đúng cách Next thật sự tạo ra --
    // không tự bịa chuỗi digest -- bằng cách gọi thẳng redirect() thật, y hệt cách một Server
    // Action thật sẽ ném nó ra khỏi thân hàm được bọc.
    const wrapped = withUsage('createScreen', async () => {
      redirect('/projects/p1');
    });

    await expect(wrapped()).rejects.toMatchObject({ digest: expect.stringContaining('NEXT_REDIRECT;') });

    const rows = await prisma.usageEvent.findMany();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ name: 'createScreen', outcome: 'ok' });
  });

  it('vẫn ghi được khi không có session', async () => {
    sessionRef.current = null;

    const wrapped = withUsage('anonAction', async () => 'ok');
    await expect(wrapped()).resolves.toBe('ok');

    const rows = await prisma.usageEvent.findMany();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.actorId).toBeNull();
  });
});
