/**
 * A date-time in the app's locale, not the browser's. Bare `toLocaleString()` printed
 * "9/8/2026, 2:43:20 PM" inside a Vietnamese UI because it follows the browser's language, and
 * the seconds were noise in every place it was used.
 */
export function formatDateTime(value: string | number | Date, locale: string): string {
  return new Date(value).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
}

/** A date without the time, in the app's locale (approval dates in design history). */
export function formatDate(value: string | number | Date, locale: string): string {
  return new Date(value).toLocaleDateString(locale, { dateStyle: 'medium' });
}
