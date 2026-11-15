'use client';

import { useEffect, type ReactNode } from 'react';
import { usePathname } from '@/i18n/navigation';
import { AppSidebar } from '@/components/app-sidebar';
import { ToastProvider } from '@/components/ui/toast';
import { signalRouteChange } from '@/lib/view-transition';

/**
 * Sidebar + content. Sign-in is the one page without the sidebar: there is nothing to navigate
 * to before there is a session, and a column of skeleton rows next to the sign-in pitch reads
 * as a broken app.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  // Tells a pending Curate | View view transition (lib/view-transition.ts) that the new route
  // has rendered, so the browser can animate to it. An effect, so it runs after the commit.
  useEffect(() => {
    signalRouteChange();
  }, [pathname]);

  if (pathname === '/signin') {
    return <main className="flex min-h-dvh flex-col">{children}</main>;
  }

  return (
    <ToastProvider>
      <div className="min-h-dvh md:flex">
        <AppSidebar />
        {/* `min-w-0` lets wide children (the screen list, the authoring canvas) scroll inside the
            column instead of pushing the page sideways past the sidebar. Vertical padding steps
            down on small screens -- 40px above the fold is a sixth of a phone viewport. */}
        <main className="min-w-0 flex-1 py-6 sm:py-10">{children}</main>
      </div>
    </ToastProvider>
  );
}
