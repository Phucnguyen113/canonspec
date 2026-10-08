// Tên hiển thị của một actor trên các bảng usage. githubLogin đứng trước vì đó là khoá định danh
// của app (xem comment của User.githubLogin trong schema); name/email chỉ để người đọc nhận ra.
//
// Hai trường hợp không có `user`, phân biệt bằng actorId -- cả hai phải hiện ra chứ không bị bỏ:
//  - actorId null  -> event không có người (trang signin): "Ẩn danh", không có trang chi tiết.
//  - actorId có    -> user đã bị xoá nhưng event còn (không có FK): vẫn link được tới chi tiết.
import { Link } from '@/i18n/navigation';
import { usageUserHref } from '@/lib/usage/links';
import type { UsageActor } from '@/lib/usage/queries';

type Props = {
  actorId: string | null;
  user: UsageActor | null;
  days: number;
  labels: { anonymous: string; deletedUser: string };
};

export function UsageActorName({ actorId, user, days, labels }: Props) {
  if (actorId === null) {
    return <span className="text-ink-muted italic">{labels.anonymous}</span>;
  }

  const primary = user ? (user.githubLogin ?? user.name ?? user.email ?? actorId) : labels.deletedUser;
  const secondary = user ? [user.name, user.email].filter((part) => part && part !== primary).join(' · ') : actorId;

  return (
    <div className="flex flex-col">
      <Link href={usageUserHref(actorId, days)} className="link">
        {primary}
      </Link>
      {secondary ? <span className="text-xs text-ink-muted">{secondary}</span> : null}
    </div>
  );
}
