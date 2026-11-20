import { getTranslations } from 'next-intl/server';
import { Link } from '@/i18n/navigation';
import type { ChangeRequestStatus } from '@canonspec/shared';
import { changeRequestPath } from '@/components/change-request-banner';
import { ChangeRequestStatusTag } from '@/components/change-request-status-tag';

export type ChangeRequestHistoryRow = { code: string; title: string; status: ChangeRequestStatus };

/** Every change request the object was ever a member of (newest first). Nothing when it has none. */
export async function ChangeRequestHistory({ rows, projectId, locale }: { rows: ChangeRequestHistoryRow[]; projectId: string; locale: string }) {
  if (rows.length === 0) return null;
  const t = await getTranslations('ChangeRequests');
  return (
    <section className="mt-8 flex flex-col gap-2">
      <h2 className="text-sm font-semibold">{t('history.title')}</h2>
      <ul className="flex flex-col gap-1.5 text-sm">
        {rows.map((row) => (
          <li key={row.code} className="flex flex-wrap items-center gap-2">
            <Link href={changeRequestPath(projectId, row.code) ?? '#'} locale={locale} className="link font-mono">
              {row.code}
            </Link>
            <span>{row.title}</span>
            <ChangeRequestStatusTag status={row.status} />
          </li>
        ))}
      </ul>
    </section>
  );
}
