/** Fill `{name}` placeholders in a message pulled from next-intl with `.raw()`.
 *
 * `.raw()` is used where the values aren't known at server-render time (a design being
 * deleted, a row being imported), so interpolation has to happen client-side. Shared by
 * design-manager and figma-import-form rather than redeclared in each. */
export function formatMessage(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce((acc, [key, value]) => acc.replaceAll(`{${key}}`, String(value)), template);
}
