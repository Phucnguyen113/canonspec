import { getTranslations } from 'next-intl/server';
import { parseChangeRequestCode } from '@canonspec/shared';
import { Link } from '@/i18n/navigation';
import type { ChangeRequestAnnotation } from '@/lib/change-request/read';

/** Path of a change request's page, from its code (`CR-12`); undefined for a bad code. */
export function changeRequestPath(projectId: string, code: string): string | undefined {
  const n = parseChangeRequestCode(code);
  return n ? `/projects/${projectId}/change-requests/${n}` : undefined;
}

/** A notice under the title of an object held by an open change request. Title is user/agent
 * text: rendered as text by React, never as HTML. */
export async function ChangeRequestBanner({ annotation, href }: { annotation: ChangeRequestAnnotation; href: string }) {
  const t = await getTranslations('ChangeRequests');
  const values = { code: annotation.code, title: annotation.title, status: t(`status.${annotation.status}`) };
  return (
    <div role="status" className="mb-4 rounded-lg border border-line bg-warning-soft px-4 py-3 text-sm">
      <Link href={href} className="link">
        {annotation.planned ? t('banner.planned', values) : t('banner.held', values)}
      </Link>
    </div>
  );
}
