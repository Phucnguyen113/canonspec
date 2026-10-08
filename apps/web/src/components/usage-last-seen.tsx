// "3 ngày trước" thay vì ngày giờ tuyệt đối: câu hỏi ở cột này là "lâu chưa", và giờ tương đối
// không phụ thuộc múi giờ của server (app không cấu hình timeZone cho next-intl). Giờ chính xác
// vẫn có trong tooltip cho ai cần.
import { getFormatter } from 'next-intl/server';

export async function UsageLastSeen({ at, now }: { at: Date; now: Date }) {
  const format = await getFormatter();
  return (
    <time dateTime={at.toISOString()} title={at.toISOString()} className="whitespace-nowrap">
      {format.relativeTime(at, now)}
    </time>
  );
}
