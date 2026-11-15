'use client';

import type { ComponentProps } from 'react';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import { navigateWithTransition } from '@/lib/view-transition';

/**
 * A Curate | View tab link that crossfades between the two pages with the View Transitions API
 * where the browser has it (lib/view-transition.ts). `onNavigate` only fires for a same-tab
 * client navigation, so Ctrl/Cmd-click and middle-click still open a new tab untouched.
 */
export function ScreenTabLink({ href, ...props }: Omit<ComponentProps<typeof Link>, 'href'> & { href: string }) {
  const router = useRouter();
  const pathname = usePathname();
  return (
    <Link
      {...props}
      href={href}
      onNavigate={(event) => {
        event.preventDefault();
        navigateWithTransition(() => router.push(href), { samePage: href === pathname });
      }}
    />
  );
}
