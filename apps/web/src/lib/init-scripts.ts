// The <head> scripts that run before first paint, and the storage keys they read. They live in a
// plain module, not beside the client components that also use the keys: a value exported from a
// 'use client' file reaches a Server Component as a client reference, not as the string, and
// interpolating one into the layout's inline script renders the reference's stub instead.

export const THEME_STORAGE_KEY = 'screen-spec-theme';
export const SIDEBAR_STORAGE_KEY = 'screen-spec-sidebar';

/**
 * Theme: absence of `data-theme` means "system" -- the CSS falls through to `color-scheme:
 * light dark`. So an unset or corrupt value writes nothing rather than guessing a side.
 */
export const THEME_INIT_SCRIPT = `
try {
  var t = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {}
`.trim();

/** Sidebar rail state (components/app-sidebar.tsx); absent means expanded. */
export const SIDEBAR_INIT_SCRIPT = `
try {
  if (localStorage.getItem(${JSON.stringify(SIDEBAR_STORAGE_KEY)}) === 'collapsed') document.documentElement.dataset.sidebar = 'collapsed';
} catch (e) {}
`.trim();
