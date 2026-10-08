// Điểm ghi duy nhất chạm DB cho toàn bộ usage analytics (2026-09-08-usage-analytics).
// Mọi điểm ghi khác (MCP tool guard, prompt handler, Server Action wrapper, page component)
// đều đi qua đây, nên tính chất "không bao giờ throw" chỉ cần đúng ở một chỗ.
import 'server-only';
import { getOptionalSession } from '@/lib/auth-guard';
import { prisma } from '@/lib/prisma';

export type UsageSurface = 'mcp_tool' | 'mcp_prompt' | 'action' | 'page' | 'plugin_api';
export type UsageOutcome = 'ok' | 'business' | 'internal';

export type UsageEventInput = {
  surface: UsageSurface;
  name: string;
  outcome: UsageOutcome;
  actorId?: string | null;
  projectId?: string | null;
  screenId?: string | null;
};

/**
 * Ghi một event. KHÔNG BAO GIỜ throw hay reject -- xem Global Constraints. Người gọi luôn
 * `await` (bỏ await sẽ mất event âm thầm khi Next kết thúc request trước lúc promise resolve),
 * nhưng không bao giờ cần try/catch quanh nó.
 */
export async function recordUsage(event: UsageEventInput): Promise<void> {
  try {
    await prisma.usageEvent.create({
      data: {
        surface: event.surface,
        name: event.name,
        outcome: event.outcome,
        actorId: event.actorId ?? null,
        projectId: event.projectId ?? null,
        screenId: event.screenId ?? null,
      },
    });
  } catch (error) {
    console.error(`[usage] failed to record ${event.surface}:${event.name}`, error);
  }
}

/**
 * Đường tắt cho page view: `outcome` luôn 'ok' (một page component chạy tới dòng này nghĩa là
 * nó đã render được), actor tự lấy. `signin` là trang duy nhất gọi hàm này khi chưa đăng nhập,
 * nên `actorId` null ở đó là đúng chứ không phải lỗi.
 */
export async function recordPageView(
  name: string,
  ids?: { projectId?: string | null; screenId?: string | null },
): Promise<void> {
  let actorId: string | null = null;
  try {
    actorId = (await getOptionalSession())?.id ?? null;
  } catch (error) {
    console.error(`[usage] failed to resolve actor for page ${name}`, error);
  }
  await recordUsage({
    surface: 'page',
    name,
    outcome: 'ok',
    actorId,
    projectId: ids?.projectId ?? null,
    screenId: ids?.screenId ?? null,
  });
}
