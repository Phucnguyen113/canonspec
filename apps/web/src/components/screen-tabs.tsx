import { getTranslations } from 'next-intl/server';
import { ScreenTabLink } from '@/components/screen-tab-link';
import { screenTabs, type ScreenTabKey } from '@/lib/screen-links';

/**
 * The Curate | View switch under the breadcrumbs of every screen page. An editor moves between
 * the two constantly while working on a screen; before this, View was reachable only from the
 * screen list's ⋯ menu. Renders nothing for a reader (screenTabs returns no tabs).
 */
export async function ScreenTabs(props: { projectId: string; screenId: string; canEdit: boolean; active: ScreenTabKey | null }) {
  const tabs = screenTabs(props);
  if (tabs.length === 0) return null;
  const t = await getTranslations('ScreenTabs');
  return (
    <nav aria-label={t('label')} className="mb-4 inline-flex rounded-md border border-line bg-surface p-0.5 text-sm">
      {tabs.map((tab) => (
        <ScreenTabLink
          key={tab.key}
          href={tab.href}
          aria-current={tab.active ? 'page' : undefined}
          className={`rounded-sm px-3 py-1 transition-[background-color,color,box-shadow] duration-200 ${
            tab.active ? 'bg-accent-soft font-medium text-accent-text shadow-glow' : 'text-ink-muted hover:bg-surface-2 hover:text-ink'
          }`}
        >
          {t(tab.key)}
        </ScreenTabLink>
      ))}
    </nav>
  );
}
