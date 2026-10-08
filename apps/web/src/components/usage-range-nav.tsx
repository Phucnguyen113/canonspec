// Bộ chọn 7/30/90 ngày dùng chung cho /admin/usage và hai trang chi tiết. `basePath` giữ người
// đọc ở đúng trang họ đang xem khi đổi khoảng, thay vì đá về trang tổng.
import { Link } from '@/i18n/navigation';
import { ALLOWED_DAYS, type UsageRangeDays } from '@/lib/usage/range';

type Props = {
  basePath: string;
  days: UsageRangeDays;
  label: string;
  rangeLabels: Record<UsageRangeDays, string>;
};

export function UsageRangeNav({ basePath, days, label, rangeLabels }: Props) {
  return (
    <nav className="mb-8 inline-flex gap-1 rounded-lg bg-surface-2 p-1 text-sm" aria-label={label}>
      {ALLOWED_DAYS.map((option) => (
        <Link
          key={option}
          href={`${basePath}?days=${option}`}
          aria-current={option === days ? 'page' : undefined}
          className={`rounded-md px-3 py-1 transition-colors duration-150 ${option === days ? 'bg-surface font-medium text-ink shadow-sm' : 'text-ink-muted hover:text-ink'}`}
        >
          {rangeLabels[option]}
        </Link>
      ))}
    </nav>
  );
}
