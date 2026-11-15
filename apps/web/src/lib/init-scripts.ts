// The <head> scripts that run before first paint, and the storage keys they read. They live in a
// plain module, not beside the client components that also use the keys: a value exported from a
// 'use client' file reaches a Server Component as a client reference, not as the string, and
// interpolating one into the layout's inline script renders the reference's stub instead.

export const THEME_STORAGE_KEY = 'screen-spec-theme';
export const SIDEBAR_STORAGE_KEY = 'screen-spec-sidebar';

/**
 * Theme: the server renders `<html data-theme="dark">` -- dark is the default for a reader who
 * has not chosen. This script only moves the page off dark when a different choice is stored:
 * `'light'` sets light, `'system'` removes the attribute so the CSS falls through to
 * `color-scheme: light dark` and follows the OS. Anything else (nothing stored, a corrupt value,
 * storage that throws) leaves the server's dark in place.
 */
export const THEME_INIT_SCRIPT = `
try {
  var t = localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});
  if (t === 'light') document.documentElement.dataset.theme = 'light';
  else if (t === 'system') delete document.documentElement.dataset.theme;
} catch (e) {}
`.trim();

/** Sidebar rail state (components/app-sidebar.tsx); absent means expanded. */
export const SIDEBAR_INIT_SCRIPT = `
try {
  if (localStorage.getItem(${JSON.stringify(SIDEBAR_STORAGE_KEY)}) === 'collapsed') document.documentElement.dataset.sidebar = 'collapsed';
} catch (e) {}
`.trim();
