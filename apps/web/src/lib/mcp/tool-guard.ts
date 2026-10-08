// Chokepoint chung cho toàn bộ 23 MCP tool (2026-09-08-usage-analytics). Thay thế HAI bản
// `withErrorHandling` trùng nhau từng tồn tại riêng ở tools.ts:61 và write-tools.ts:59 --
// gộp lại ở đây vì cả hai giờ phải làm cùng một việc thứ hai (ghi usage), và hai bản của cùng
// một luật thì sẽ lệch nhau.
//
// Vì sao là factory bind theo request chứ không phải hàm trần: wrapper cần `actor`, mà actor
// chỉ tồn tại trong closure của registerMcpTools/registerWriteTools cho ĐÚNG request đã
// authenticate. Đã cân nhắc và loại AsyncLocalStorage (giữ nguyên được signature, khỏi sửa 23
// call site): với 23 sửa đổi cơ học thì context tường minh đáng giá hơn context ẩn -- một
// wrapper lấy actor từ không khí là thứ người đọc sau này không có cách nào truy ra.
import 'server-only';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { SessionUser } from '@/lib/auth-guard';
import { businessError } from '@/lib/mcp/write-guards';
import { checkLimits, type LimitName } from '@/lib/rate-limit';
import { recordUsage, type UsageOutcome } from '@/lib/usage/record';

/**
 * Trích id theo TÊN TRƯỜNG, không suy diễn. Toàn bộ input schema của MCP dùng tên nhất quán
 * nên map chỉ có hai dòng. `nodeId`/`designDbId`/`sectionId`/`sharedSpecId`/`commentId`/
 * `figmaNodeId` cố tình KHÔNG map: resolve chúng về screen sẽ tốn một SELECT trên mọi lời gọi
 * write, chỉ để làm đẹp analytics. Chiều project/screen đã được page view (luôn có id) và các
 * tool cầm id trực tiếp phục vụ đủ.
 */
export function pickIds(input: unknown): { projectId?: string; screenId?: string } {
  if (typeof input !== 'object' || input === null) return {};
  const record = input as Record<string, unknown>;
  const ids: { projectId?: string; screenId?: string } = {};
  if (typeof record.projectId === 'string') ids.projectId = record.projectId;
  if (typeof record.screenDbId === 'string') ids.screenId = record.screenDbId;
  return ids;
}

export type ToolGuard = (
  toolName: string,
  input: unknown,
  fn: () => Promise<CallToolResult>,
) => Promise<CallToolResult>;

// Both decode and resize a design PNG with sharp: the only read tools worth their own budget.
const IMAGE_TOOLS = new Set(['get_design_image', 'get_design_image_annotated']);

function limitsFor(kind: 'read' | 'write', toolName: string): LimitName[] {
  if (kind === 'write') return ['mcp', 'mcp_write', 'mcp_write_hourly'];
  return IMAGE_TOOLS.has(toolName) ? ['mcp', 'mcp_image'] : ['mcp'];
}

/** `kind` comes from the module that registers the tool (write-tools.ts passes 'write'), so a new
 * write tool is limited as one without anyone remembering to list it. */
export function makeToolGuard(actor: SessionUser, kind: 'read' | 'write' = 'read'): ToolGuard {
  return async (toolName, input, fn) => {
    let outcome: UsageOutcome = 'ok';
    try {
      // A refused call is a business error the agent can read and wait out, not a protocol
      // error: per user, so one runaway agent cannot spend everyone's budget.
      const decision = checkLimits(actor.id, limitsFor(kind, toolName));
      if (!decision.allowed) {
        outcome = 'business';
        return businessError(`rate limited -- too many calls, retry in ${decision.retryAfterSec}s`);
      }
      const result = await fn();
      // `isError: true` là thất bại NGHIỆP VỤ có chủ đích (sai role, stale fingerprint, stale
      // shared spec version -- xem write-guards.ts), không phải sự cố. Phân biệt được nó với
      // 'ok' là lý do cột outcome tồn tại: không có nó, một tool bị gọi 200 lần và fail 190
      // lần vì stale fingerprint sẽ hiện lên trang admin như tool phổ biến nhất hệ thống.
      if (result.isError) outcome = 'business';
      return result;
    } catch (error) {
      console.error(`[mcp:${toolName}] internal error`, error);
      outcome = 'internal';
      return businessError('internal error');
    } finally {
      // `finally` chứ không phải ba lời gọi ở ba nhánh: giá trị trả về đã được tính xong trước
      // khi khối này chạy, nên await ở đây không đổi kết quả mà vẫn đảm bảo mọi đường ra đều
      // được ghi. recordUsage tự nuốt lỗi nên khối này không thể làm hỏng lời gọi.
      await recordUsage({
        surface: 'mcp_tool',
        name: toolName,
        outcome,
        actorId: actor.id,
        ...pickIds(input),
      });
    }
  };
}
