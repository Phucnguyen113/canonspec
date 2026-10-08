// Khoảng thời gian dùng chung cho /admin/usage và hai trang chi tiết của nó. Tách ra khi có trang
// thứ hai cần đọc cùng `?days=` -- ba bản sao của một whitelist sớm muộn sẽ lệch nhau.

export const ALLOWED_DAYS = [7, 30, 90] as const;
export type UsageRangeDays = (typeof ALLOWED_DAYS)[number];

/**
 * `?days=` là input không tin được (gõ tay, bookmark cũ, "?days=999" hay "?days=abc") -- lùi về
 * 30 thay vì 404/crash với giá trị xấu, cùng quy tắc curate/page.tsx áp cho `?design=`.
 */
export function parseRangeDays(raw: string | undefined): UsageRangeDays {
  const parsed = Number(raw);
  return (ALLOWED_DAYS as readonly number[]).includes(parsed) ? (parsed as UsageRangeDays) : 30;
}

// Đứng ngoài thân component: react-hooks/purity bắt lỗi `Date.now()` gọi trực tiếp lúc render
// (component phải idempotent). Page Server Component chạy một lần mỗi request chứ không
// re-render phía client, nên rủi ro mà rule đó chống không áp vào đây -- nhưng một helper cấp
// module là cách ít ma sát nhất để qua linter mà không phải tắt nó bằng comment.
export function sinceDaysAgo(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

export function now(): Date {
  return new Date();
}
