// Bảng dùng chung cho cả bốn bề mặt trên /admin/usage (2026-09-08-usage-analytics).
//
// Luôn chia HAI KHỐI, chưa bao giờ gộp thành một danh sách sắp tăng dần: câu hỏi trang này
// sinh ra để trả lời là "phần nào của hệ thống không ai dùng", và câu trả lời đó là khối
// "chưa dùng lần nào" -- nó phải đọc được ngay, không phải cuộn xuống cuối một bảng dài đã sắp
// theo lượt gọi mới thấy các dòng 0.
import { Link } from '@/i18n/navigation';
import type { UsageRow } from '@/lib/usage/queries';

type Labels = {
  name: string;
  calls: string;
  actors: string;
  ok: string;
  business: string;
  internal: string;
  unusedHeading: string;
  unusedNone: string;
};

type Props = {
  heading: string;
  rows: UsageRow[];
  unused: readonly string[];
  /** Tắt ba cột outcome cho action/page: action chỉ ghi được ok/internal (không bao giờ
   * business -- xem with-usage.ts), và page view luôn 'ok' theo định nghĩa (record.ts). Hiện
   * ba cột đó ra sẽ chỉ là 0 hoặc gây hiểu lầm, nên ẩn hẳn thay vì hiện số vô nghĩa. */
  showOutcomes: boolean;
  /** Ghi chú hiển thị ngay dưới heading -- chỗ duy nhất đứng giữa người đọc và một kết luận sai
   * (xem actionOutcomeNote trong messages). */
  note?: string;
  /** Link từ tên tới trang "ai đã gọi thứ này". Chỉ dòng đã có event mới link -- khối "chưa dùng"
   * không có ai để liệt kê. */
  detailHref?: (name: string) => string;
  labels: Labels;
};

export function UsageTable({ heading, rows, unused, showOutcomes, note, detailHref, labels }: Props) {
  return (
    <section className="mb-10">
      <h2 className="mb-2 text-lg font-semibold">{heading}</h2>
      {note ? <p className="mb-3 max-w-2xl text-sm text-ink-muted">{note}</p> : null}

      {/* rows can legitimately be empty -- e.g. nobody has called any MCP tool in the window --
          in which case every name lives in the unused block below and no table renders here. */}
      {rows.length > 0 ? (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs font-medium text-ink-muted">
                <th className="px-3 py-2">{labels.name}</th>
                <th className="px-3 py-2 text-right">{labels.calls}</th>
                <th className="px-3 py-2 text-right">{labels.actors}</th>
                {showOutcomes ? (
                  <>
                    <th className="px-3 py-2 text-right">{labels.ok}</th>
                    <th className="px-3 py-2 text-right">{labels.business}</th>
                    <th className="px-3 py-2 text-right">{labels.internal}</th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.name}>
                  <td className="px-3 py-2 font-mono text-xs">
                    {detailHref ? (
                      <Link href={detailHref(row.name)} className="link">
                        {row.name}
                      </Link>
                    ) : (
                      row.name
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">{row.calls}</td>
                  <td className="px-3 py-2 text-right">{row.actors}</td>
                  {showOutcomes ? (
                    <>
                      <td className="px-3 py-2 text-right">{row.ok}</td>
                      <td className="px-3 py-2 text-right">{row.business}</td>
                      <td className="px-3 py-2 text-right">{row.internal}</td>
                    </>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <h3 className="mt-4 mb-2 text-sm font-medium text-ink-muted">{labels.unusedHeading}</h3>
      {unused.length === 0 ? (
        <p className="empty-state">{labels.unusedNone}</p>
      ) : (
        <ul className="flex flex-wrap gap-2">
          {unused.map((name) => (
            <li key={name} className="tag tag-neutral font-mono">
              {name}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
