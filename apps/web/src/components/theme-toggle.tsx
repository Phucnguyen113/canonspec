'use client';

import { useSyncExternalStore } from 'react';
import { useTranslations } from 'next-intl';
import { THEME_STORAGE_KEY } from '@/lib/init-scripts';

/**
 * Three states, not two, cycled Dark → Light → System. Dark is the default for a reader who
 * has never touched the control (the server renders `data-theme="dark"`). "System" is a stored
 * choice and a real state rather than a synonym for whichever branch the OS currently sits on
 * -- a reader on System who crosses their OS's sunset schedule expects the app to follow them.
 *
 * Collapsing this to a two-way toggle would delete System permanently the first time
 * anyone touched the control, which is the usual reason apps that "support" the OS setting
 * quietly stop following it.
 */
export const THEMES = ['dark', 'light', 'system'] as const;
export type Theme = (typeof THEMES)[number];

// THEME_INIT_SCRIPT runs before first paint, inlined into <head> by the locale layout. Anything
// later -- a useEffect, a provider, even a module-scope statement in a client bundle -- paints the
// OS theme first and then corrects it, which is the white flash it exists to prevent. It and the
// storage key live in lib/init-scripts.ts, a plain module the server layout can import as a string.

function applyTheme(theme: Theme) {
  const root = document.documentElement;

  if (theme === 'system') {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = theme;
  }

  // Every choice is stored, System included: nothing stored now means the dark default, so
  // removing the key would send a System reader back to dark on the next load.
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Private browsing, or storage disabled by policy. The theme still applies for this
    // page view; it just will not survive a reload. Losing persistence is not a reason to
    // lose the click.
  }
}

/**
 * The current theme, read from the DOM rather than held in React state.
 *
 * `data-theme` on <html> is the single source of truth -- the inline <head> script writes it
 * before React exists, and CSS reads it directly. Mirroring it into `useState` would make a
 * second, lesser copy: it needs an effect to initialise (which React now lints against, for
 * good reason), and a per-component copy means the header's two ThemeToggles -- the desktop
 * one and the mobile one, both always mounted -- each track the theme separately, so clicking
 * one leaves the other announcing a state that is no longer true.
 *
 * `useSyncExternalStore` is the API for exactly this shape: subscribe to an external system,
 * read from it during render, and declare what the server sees.
 */
function subscribe(onStoreChange: () => void) {
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, { attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

function getSnapshot(): Theme {
  const value = document.documentElement.dataset.theme;
  return value === 'light' || value === 'dark' ? value : 'system';
}

// The server has no localStorage, so it renders the default: dark, the same value it writes
// onto <html>. This is the value React also uses for the first client render, which is what keeps
// hydration consistent -- and it costs nothing visually, because which glyph is VISIBLE is
// decided in CSS off the attribute the inline script already set, not by this value.
function getServerSnapshot(): Theme {
  return 'dark';
}

export function ThemeToggle() {
  const t = useTranslations('Nav');
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const next = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];

  const label = {
    system: t('themeSystem'),
    light: t('themeLight'),
    dark: t('themeDark'),
  } as const;

  return (
    <button
      type="button"
      // No setState: applyTheme writes `data-theme`, the MutationObserver in `subscribe`
      // sees it, and every mounted toggle re-reads the same value. One write, one source.
      onClick={() => applyTheme(next)}
      className="btn btn-sm btn-ghost h-8 w-8 p-0"
      // Names the current state and what the click does. A bare "Theme" would leave a
      // screen-reader user cycling blind through three states to find out where they are.
      aria-label={t('themeCycle', { current: label[theme], next: label[next] })}
      title={t('themeCycle', { current: label[theme], next: label[next] })}
    >
      {/* All three ship; CSS reveals exactly one. Rendering only the active icon would
          mean picking it in JS, which cannot happen until after hydration -- and a header
          control that pops in one frame late is precisely the flicker the inline script
          was written to avoid. */}
      <svg viewBox="0 0 20 20" aria-hidden className="theme-icon theme-icon-system h-4 w-4">
        <rect x="2" y="3.5" width="16" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M7 17h6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      <svg viewBox="0 0 20 20" aria-hidden className="theme-icon theme-icon-light h-4 w-4">
        <circle cx="10" cy="10" r="3.6" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M10 2.4v1.8M10 15.8v1.8M17.6 10h-1.8M4.2 10H2.4M15.4 4.6l-1.3 1.3M5.9 14.1l-1.3 1.3M15.4 15.4l-1.3-1.3M5.9 5.9L4.6 4.6"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
      <svg viewBox="0 0 20 20" aria-hidden className="theme-icon theme-icon-dark h-4 w-4">
        <path
          d="M16.3 12.4A6.8 6.8 0 0 1 7.6 3.7a6.8 6.8 0 1 0 8.7 8.7Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}
