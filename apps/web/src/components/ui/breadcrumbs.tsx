import { useTranslations } from 'next-intl';
import { Link } from '@/i18n/navigation';

export type Crumb = { label: string; href?: string };

/**
 * Where the page sits, above its title. Replaces the per-page "← Back to …" links, which only
 * ever knew one level up and duplicated the sidebar.
 */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  const t = useTranslations('Common');
  return (
    <nav aria-label={t('breadcrumb')} className="mb-3 min-w-0">
      <ol className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-ink-faint">
        {items.map((item, index) => (
          <li key={`${item.label}-${index}`} className="flex min-w-0 items-center gap-1.5">
            {index > 0 && <span aria-hidden>/</span>}
            {item.href ? (
              <Link href={item.href} className="truncate rounded-xs transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
                {item.label}
              </Link>
            ) : (
              <span className="truncate text-ink-muted" aria-current="page">
                {item.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}
