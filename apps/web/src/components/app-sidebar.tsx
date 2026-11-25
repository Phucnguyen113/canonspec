'use client';

import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { signOut } from 'next-auth/react';
import { useTranslations } from 'next-intl';
import { Link, usePathname } from '@/i18n/navigation';
import { LanguageSwitcher } from '@/components/language-switcher';
import { ThemeToggle } from '@/components/theme-toggle';
import { withBasePath } from '@/lib/base-path';
import { SIDEBAR_STORAGE_KEY } from '@/lib/init-scripts';
import type { NavPayload } from '@/app/api/nav/route';
import { BrandMark } from '@/components/brand-mark';

/**
 * The app's navigation, replacing the old top bar. The top bar held two settings links and a
 * sign-in cluster and never changed with where the reader was; inside a project there was no
 * way to reach its screens, shared specs or export except through that project's own page
 * header. The sidebar lists every project the reader can open and expands the current one.
 *
 * Desktop: a full-height column that collapses to an icon rail. The collapsed state lives on
 * <html data-sidebar> exactly the way the theme lives on <html data-theme> -- written before
 * first paint by SIDEBAR_INIT_SCRIPT (lib/init-scripts.ts) and read back with useSyncExternalStore -- so a reader who
 * collapsed it never watches it open and snap shut on load.
 *
 * Below `md`: a slim top bar and a drawer. The drawer always shows the expanded layout; an icon
 * rail on a phone saves nothing worth having.
 */

function subscribeCollapsed(onStoreChange: () => void) {
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, { attributeFilter: ['data-sidebar'] });
  return () => observer.disconnect();
}

const getCollapsed = () => document.documentElement.dataset.sidebar === 'collapsed';

function setCollapsed(collapsed: boolean) {
  const root = document.documentElement;
  if (collapsed) root.dataset.sidebar = 'collapsed';
  else delete root.dataset.sidebar;
  try {
    if (collapsed) localStorage.setItem(SIDEBAR_STORAGE_KEY, 'collapsed');
    else localStorage.removeItem(SIDEBAR_STORAGE_KEY);
  } catch {
    // Storage blocked: the click still applies for this page view.
  }
}

/** `/projects/<id>/…` → `<id>`; anything else → null. Locale is already stripped by usePathname. */
function projectIdFrom(pathname: string): string | null {
  return /^\/projects\/([^/]+)/.exec(pathname)?.[1] ?? null;
}

function useNav(activeProjectId: string | null, pathname: string) {
  const [nav, setNav] = useState<NavPayload | null>(null);

  // Refetched on every navigation, not once: a project created, renamed or shared a moment ago
  // has to show up without a reload, and the request is one indexed query.
  useEffect(() => {
    const controller = new AbortController();
    const query = activeProjectId ? `?project=${encodeURIComponent(activeProjectId)}` : '';
    fetch(withBasePath(`/api/nav${query}`), { signal: controller.signal, cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<NavPayload>) : null))
      .then((data) => {
        if (data) setNav(data);
      })
      .catch(() => {
        // Aborted by the next navigation, or offline. Keep the last good list on screen.
      });
    return () => controller.abort();
  }, [activeProjectId, pathname]);

  return nav;
}

export function AppSidebar() {
  const t = useTranslations('Nav');
  const pathname = usePathname();
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const activeProjectId = projectIdFrom(pathname);
  const nav = useNav(activeProjectId, pathname);

  // Close the drawer on navigation. Adjusted during render rather than in an effect, so the new
  // page is never painted with the drawer still covering it (same pattern the old header used).
  const [openPath, setOpenPath] = useState(pathname);
  if (openPath !== pathname) {
    setOpenPath(pathname);
    setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <>
      {/* Phone bar. */}
      <div className="sticky top-0 z-40 flex items-center justify-between gap-2 border-b border-line bg-canvas/90 px-4 py-2 backdrop-blur md:hidden">
        <Brand rail={false} />
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="btn btn-sm btn-ghost h-9 w-9 p-0"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={t('menuOpen')}
        >
          <Icon name="menu" />
        </button>
      </div>

      {open && (
        <div className="fixed inset-0 z-50 md:hidden">
          <button type="button" aria-label={t('menuClose')} className="animate-fade-in absolute inset-0 bg-scrim" onClick={() => setOpen(false)} />
          <aside id={panelId} className="animate-slide-in-left absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col border-r border-line bg-surface">
            <SidebarBody nav={nav} pathname={pathname} activeProjectId={activeProjectId} rail={false} onClose={() => setOpen(false)} />
          </aside>
        </div>
      )}

      {/* Desktop column. Its width and every collapsed-state rule below are CSS, keyed off
          <html data-sidebar>, never React state: the attribute is set before first paint, React
          is not, and a JS-driven rail would render expanded content into the narrow column on
          every full page load until hydration caught up. */}
      <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line bg-surface transition-[width] duration-200 [view-transition-name:app-sidebar] md:flex collapsed:w-14">
        <SidebarBody nav={nav} pathname={pathname} activeProjectId={activeProjectId} rail />
      </aside>
    </>
  );
}

/** Applies a `collapsed:` class only on the desktop rail -- the drawer never collapses, even
    when <html> carries the attribute from the reader's desktop preference. */
const rc = (rail: boolean, classes: string) => (rail ? classes : '');

function Brand({ rail }: { rail: boolean }) {
  const t = useTranslations('Nav');
  return (
    <Link
      href="/"
      className="flex min-w-0 items-center gap-2.5 rounded-sm font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <BrandMark className="h-7 w-7 shrink-0 text-accent" />
      <span className={`truncate font-[family-name:var(--font-display)] font-extrabold [font-stretch:112%] ${rc(rail, 'collapsed:sr-only')}`}>{t('appName')}</span>
    </Link>
  );
}

type BodyProps = {
  nav: NavPayload | null;
  pathname: string;
  activeProjectId: string | null;
  /** True for the desktop column, which can collapse to a rail; false for the phone drawer. */
  rail: boolean;
  onClose?: () => void;
};

function SidebarBody({ nav, pathname, activeProjectId, rail, onClose }: BodyProps) {
  const t = useTranslations('Nav');
  const collapsed = useSyncExternalStore(subscribeCollapsed, getCollapsed, () => false);
  const isAdmin = nav?.user.role === 'admin';
  const identity = nav ? (nav.user.login ?? nav.user.name ?? '') : '';

  return (
    <>
      <div className={`flex h-14 shrink-0 items-center justify-between gap-2 border-b border-line px-4 ${rc(rail, 'collapsed:justify-center collapsed:px-2')}`}>
        <Brand rail={rail} />
        {onClose && (
          <button type="button" onClick={onClose} className="btn btn-sm btn-ghost h-8 w-8 p-0" aria-label={t('menuClose')}>
            <Icon name="close" />
          </button>
        )}
      </div>

      <nav className="flex min-h-0 flex-1 flex-col gap-6 overflow-x-hidden overflow-y-auto px-2 py-4">
        <div className="flex flex-col gap-0.5">
          <SectionLabel rail={rail}>{t('projects')}</SectionLabel>

          {nav === null ? (
            <ProjectSkeleton rail={rail} />
          ) : nav.projects.length === 0 ? (
            <p className={`px-2.5 py-1.5 text-sm text-ink-faint ${rc(rail, 'collapsed:hidden')}`}>{t('noProjects')}</p>
          ) : (
            nav.projects.map((project) => {
              const isActive = project.id === activeProjectId;
              const base = `/projects/${project.id}`;
              return (
                <div key={project.id} className="flex flex-col gap-0.5">
                  <NavItem
                    href={base}
                    label={project.name}
                    rail={rail}
                    // The project row is the current page only on the rail, where its sub-links
                    // are hidden; expanded, the sub-link carries the highlight and the row is bold.
                    emphasis={isActive}
                    className={isActive ? rc(rail, 'collapsed:bg-accent-soft collapsed:text-accent-text') : undefined}
                    leading={<ProjectMark name={project.name} active={isActive} />}
                  />
                  {isActive && (
                    <div className={`ml-[1.125rem] flex flex-col gap-0.5 border-l border-line pl-2 ${rc(rail, 'collapsed:hidden')}`}>
                      <NavItem href={`${base}/guide`} label={t('guide')} active={pathname.startsWith(`${base}/guide`)} rail={false} compact />
                      <NavItem href={base} label={t('screens')} active={pathname === base || pathname.startsWith(`${base}/screens`)} rail={false} compact />
                      <NavItem href={`${base}/flows`} label={t('flows')} active={pathname.startsWith(`${base}/flows`)} rail={false} compact />
                      <NavItem href={`${base}/shared-specs`} label={t('sharedSpecs')} active={pathname.startsWith(`${base}/shared-specs`)} rail={false} compact />
                      <NavItem href={`${base}/change-requests`} label={t('changeRequests')} active={pathname.startsWith(`${base}/change-requests`)} rail={false} compact />
                      <NavItem href={`${base}/questions`} label={t('questions')} active={pathname.startsWith(`${base}/questions`)} rail={false} compact />
                      <NavItem href={`${base}/export`} label={t('exportAll')} active={pathname.startsWith(`${base}/export`)} rail={false} compact />
                      {nav.activeProject?.id === project.id && nav.activeProject.canMaintain && (
                        <NavItem href={`${base}/settings`} label={t('projectSettings')} active={pathname.startsWith(`${base}/settings`)} rail={false} compact />
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="flex flex-col gap-0.5">
          <SectionLabel rail={rail}>{t('sectionAccount')}</SectionLabel>
          <NavItem href="/teams" label={t('teams')} icon="team" active={pathname.startsWith('/teams')} rail={rail} />
          <NavItem href="/settings/figma-token" label={t('figmaToken')} icon="figma" active={pathname.startsWith('/settings/figma-token')} rail={rail} />
          <NavItem href="/settings/api-keys" label={t('apiKeys')} icon="key" active={pathname.startsWith('/settings/api-keys')} rail={rail} />
        </div>

        {isAdmin && (
          <div className="flex flex-col gap-0.5">
            <SectionLabel rail={rail}>{t('sectionAdmin')}</SectionLabel>
            <NavItem href="/admin/users" label={t('users')} icon="users" active={pathname.startsWith('/admin/users')} rail={rail} />
            <NavItem href="/admin/usage" label={t('usage')} icon="chart" active={pathname.startsWith('/admin/usage')} rail={rail} />
          </div>
        )}
      </nav>

      <div className={`flex shrink-0 flex-col gap-2 border-t border-line p-2 ${rc(rail, 'collapsed:items-center')}`}>
        {nav && (
          <div className={`flex items-center gap-2 px-1 ${rc(rail, 'collapsed:flex-col collapsed:px-0')}`}>
            <span
              aria-hidden
              title={identity}
              className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-surface-2 text-xs font-semibold text-ink-muted uppercase"
            >
              {identity.slice(0, 1) || '?'}
            </span>
            <span className={`min-w-0 flex-1 truncate text-sm text-ink-muted ${rc(rail, 'collapsed:sr-only')}`}>{identity}</span>
            <button
              type="button"
              onClick={() => signOut()}
              className="btn btn-sm btn-ghost h-8 w-8 shrink-0 p-0"
              aria-label={t('signOut')}
              title={t('signOut')}
            >
              <Icon name="signout" />
            </button>
          </div>
        )}
        <div className={`flex items-center gap-1 ${rc(rail, 'collapsed:flex-col')}`}>
          <div className={`min-w-0 flex-1 [&_select]:w-full ${rc(rail, 'collapsed:hidden')}`}>
            <LanguageSwitcher />
          </div>
          <ThemeToggle />
          {/* No collapse control in the drawer: the drawer always shows the full layout. */}
          {rail && (
            <button
              type="button"
              onClick={() => setCollapsed(!collapsed)}
              className="btn btn-sm btn-ghost h-8 w-8 p-0"
              aria-label={collapsed ? t('sidebarExpand') : t('sidebarCollapse')}
              title={collapsed ? t('sidebarExpand') : t('sidebarCollapse')}
            >
              <span className="collapsed:hidden">
                <Icon name="collapse" />
              </span>
              <span className="hidden collapsed:block">
                <Icon name="expand" />
              </span>
            </button>
          )}
        </div>
      </div>
    </>
  );
}

function SectionLabel({ rail, children }: { rail: boolean; children: ReactNode }) {
  return (
    <>
      <p className={`eyebrow px-2.5 pb-1 ${rc(rail, 'collapsed:hidden')}`}>{children}</p>
      {rail && <span aria-hidden className="mx-auto mb-1 hidden h-px w-6 bg-line collapsed:block" />}
    </>
  );
}

type NavItemProps = {
  href: string;
  label: string;
  rail: boolean;
  active?: boolean;
  /** Bold and full-ink without the current-page fill: the open project's own row. */
  emphasis?: boolean;
  compact?: boolean;
  icon?: IconName;
  leading?: ReactNode;
  className?: string;
};

function NavItem({ href, label, rail, active = false, emphasis = false, compact = false, icon, leading, className }: NavItemProps) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      // The tooltip is the only label a rail item shows. Harmless when expanded.
      title={rail ? label : undefined}
      className={`group flex min-w-0 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
        compact ? 'py-1' : 'py-1.5'
      } ${rc(rail, 'collapsed:h-9 collapsed:justify-center collapsed:px-0 collapsed:py-0')} ${
        active
          ? 'nav-active'
          : emphasis
            ? 'font-medium text-ink hover:bg-surface-2'
            : 'text-ink-muted hover:bg-surface-2 hover:text-ink'
      } ${className ?? ''}`}
    >
      {leading ?? (icon && <Icon name={icon} />)}
      <span className={`truncate ${rc(rail, 'collapsed:sr-only')}`}>{label}</span>
    </Link>
  );
}

function ProjectMark({ name, active }: { name: string; active: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid h-5 w-5 shrink-0 place-items-center rounded text-[11px] leading-none font-semibold uppercase ${
        active ? 'bg-accent text-on-accent' : 'bg-surface-2 text-ink-muted group-hover:text-ink'
      }`}
    >
      {name.trim().slice(0, 1) || '·'}
    </span>
  );
}

function ProjectSkeleton({ rail }: { rail: boolean }) {
  return (
    <div aria-hidden className="flex flex-col gap-2 px-2.5 py-1">
      {[70, 52, 61].map((width) => (
        <div key={width} className="flex items-center gap-2.5">
          <span className="h-5 w-5 shrink-0 animate-pulse rounded bg-surface-2" />
          <span className={`h-3 animate-pulse rounded bg-surface-2 ${rc(rail, 'collapsed:hidden')}`} style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  );
}

type IconName = 'menu' | 'close' | 'team' | 'figma' | 'key' | 'users' | 'chart' | 'signout' | 'collapse' | 'expand';

const ICON_PATHS: Record<IconName, ReactNode> = {
  menu: <path d="M3 6h14M3 10h14M3 14h14" />,
  close: <path d="M5 5l10 10M15 5L5 15" />,
  team: (
    <>
      <circle cx="7.5" cy="7" r="2.75" />
      <path d="M2.5 16c.6-2.6 2.6-4 5-4s4.4 1.4 5 4" />
      <path d="M13 4.6a2.6 2.6 0 0 1 0 4.9M14.6 12.2c1.4.5 2.4 1.8 2.9 3.8" />
    </>
  ),
  figma: (
    <>
      <path d="M7.5 2.5h5a2.5 2.5 0 0 1 0 5h-5a2.5 2.5 0 0 1 0-5Z" />
      <path d="M7.5 7.5H10v5H7.5a2.5 2.5 0 0 1 0-5Z" />
      <circle cx="12.5" cy="10" r="2.5" />
      <path d="M7.5 12.5H10V15a2.5 2.5 0 1 1-2.5-2.5Z" />
    </>
  ),
  key: (
    <>
      <circle cx="7" cy="13" r="3.5" />
      <path d="m9.5 10.5 7-7M14 6l2 2" />
    </>
  ),
  users: (
    <>
      <circle cx="10" cy="7" r="3" />
      <path d="M4 17c.8-3 3.2-4.5 6-4.5s5.2 1.5 6 4.5" />
    </>
  ),
  chart: <path d="M3 16.5h14M5.5 13V9M10 13V4.5M14.5 13V7.5" />,
  signout: (
    <>
      <path d="M8 3.5H5a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 5 16.5h3" />
      <path d="M12 6.5 15.5 10 12 13.5M15.5 10H8" />
    </>
  ),
  collapse: (
    <>
      <rect x="3" y="3.5" width="14" height="13" rx="2" />
      <path d="M8 3.5v13M13 8l-2 2 2 2" />
    </>
  ),
  expand: (
    <>
      <rect x="3" y="3.5" width="14" height="13" rx="2" />
      <path d="M8 3.5v13M11 8l2 2-2 2" />
    </>
  ),
};

function Icon({ name }: { name: IconName }) {
  return (
    <svg
      viewBox="0 0 20 20"
      aria-hidden
      className="h-4 w-4 shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}
