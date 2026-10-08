// Đường dẫn tới hai trang chi tiết của /admin/usage. Một chỗ duy nhất dựng URL để trang tổng,
// các bảng và chính trang chi tiết (khi đổi khoảng thời gian) không lệch nhau.
import type { UsageSurface } from '@/lib/usage/record';

export function usageFeatureHref(surface: UsageSurface, name: string, days?: number): string {
  const path = `/admin/usage/features/${surface}/${encodeURIComponent(name)}`;
  return days === undefined ? path : `${path}?days=${days}`;
}

export function usageUserHref(actorId: string, days?: number): string {
  const path = `/admin/usage/users/${encodeURIComponent(actorId)}`;
  return days === undefined ? path : `${path}?days=${days}`;
}

/** Tham số động của route tới đây ở dạng còn mã hoá; `%` lạc chỗ thì giữ nguyên thay vì crash. */
export function decodeRouteParam(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
