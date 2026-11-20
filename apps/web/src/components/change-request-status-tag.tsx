import { getTranslations } from 'next-intl/server';
import type { ChangeRequestStatus } from '@canonspec/shared';

const TAG_CLASS: Record<ChangeRequestStatus, string> = {
  proposed: 'tag-neutral',
  open: 'tag-accent',
  in_review: 'tag-warning',
  approved: 'tag-positive',
  cancelled: 'tag-danger',
};

/** A change request's status as a `.tag`, labelled from `ChangeRequests.status.<status>`.
 * An async server component: render it from server components only. */
export async function ChangeRequestStatusTag({ status }: { status: ChangeRequestStatus }) {
  const t = await getTranslations('ChangeRequests');
  return <span className={`tag ${TAG_CLASS[status]}`}>{t(`status.${status}`)}</span>;
}
