// Chokepoint cho 42 Server Action (2026-09-08-usage-analytics).
//
// Chỉ ghi được 'ok' | 'internal', KHÔNG ghi được 'business': 42 action không thống nhất kiểu
// trả về ({success:false} vs {status:'error'} vs mảng trần), nên wrapper generic không có cách
// nào đọc "thất bại nghiệp vụ" mà không special-case từng chỗ -- mà special-case từng chỗ thì
// wrapper còn ý nghĩa gì nữa. Ép 42 action về một kiểu là refactor riêng, ngoài phạm vi.
//
// projectId/screenId luôn null vì lý do y hệt: 42 signature không đồng dạng (FormData, tham số
// vị trí, object). Chiều project/screen do page view gánh.
import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { getOptionalSession } from '@/lib/auth-guard';
import { recordUsage, type UsageOutcome } from '@/lib/usage/record';

export function withUsage<A extends unknown[], R>(
  name: string,
  fn: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return async (...args: A): Promise<R> => {
    let outcome: UsageOutcome = 'ok';
    try {
      return await fn(...args);
    } catch (error) {
      // `redirect()`/`notFound()` (và anh em của chúng: `permanentRedirect`, `forbidden`,
      // `unauthorized`) hoạt động bằng cách THROW -- Next bắt throw đó ở lớp trên để làm điều
      // hướng/render trang lỗi, không phải để báo lỗi. `createScreen` (screens.ts) kết thúc
      // bằng redirect(); nếu wrapper ghi 'internal' cho throw đó thì MỌI lần thành công của
      // action này sẽ tự ghi thành thất bại -- ngược hẳn thực tế và làm hỏng chính con số mà
      // wrapper tồn tại để tạo ra.
      //
      // `unstable_rethrow` là API công khai của Next (next/navigation, đã xác minh trên
      // next@16.2.10 tại node_modules/next/dist/client/components/unstable-rethrow.server.js)
      // dành đúng cho việc này: gọi nó ở đầu catch, nó THROW LẠI nếu `error` là một trong các
      // control-flow throw của Next (redirect/notFound/permanentRedirect/forbidden/unauthorized,
      // và cả các throw nội bộ khác như dynamic-rendering bailout) và ngược lại thì trả về bình
      // thường (không ném). Đã thực chạy bằng tay (node -e, ngoài ngữ cảnh request) để xác nhận
      // hai điều: (1) redirect() ném một Error với `.digest` dạng `NEXT_REDIRECT;replace;<url>;
      // 307;`, notFound() ném với `.digest` là `NEXT_HTTP_ERROR_FALLBACK;404`, và
      // unstable_rethrow ném LẠI đúng object đó; (2) với một Error thường (không digest),
      // unstable_rethrow trả về bình thường, không ném gì.
      //
      // Nếu dòng dưới ném: nó ném ra khỏi khối catch này ngay lập tức, `outcome` vẫn giữ giá trị
      // khởi tạo 'ok', và finally bên dưới vẫn chạy để ghi đúng một event 'ok' rồi cho lỗi (thật
      // ra là tín hiệu điều hướng) tiếp tục lan lên client -- không đổi hành vi throw, chỉ đổi
      // outcome ghi lại. Chỉ khi KHÔNG ném (nghĩa là lỗi thật) mới chạy tới hai dòng dưới.
      unstable_rethrow(error);
      // Ghi rồi NÉM LẠI. Người gọi ở client đang bắt lỗi này; nuốt nó ở đây sẽ biến một action
      // hỏng thành một action im lặng không làm gì.
      outcome = 'internal';
      throw error;
    } finally {
      let actorId: string | null = null;
      try {
        actorId = (await getOptionalSession())?.id ?? null;
      } catch (error) {
        console.error(`[usage] failed to resolve actor for action ${name}`, error);
        actorId = null;
      }
      await recordUsage({ surface: 'action', name, outcome, actorId });
    }
  };
}
