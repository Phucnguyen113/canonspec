import type { BacklinkDTO } from '@/lib/actions/spec-refs';

const MAX_LISTED = 5;

/** The text a delete confirm shows when other specs point at what is being deleted. Plain text
 * because it goes into window.confirm, the confirm the design and item deletes already use. */
export function formatIncomingRefsWarning(
  backlinks: BacklinkDTO[],
  t: (key: 'deleteWarning' | 'deleteWarningConfirm', values?: Record<string, number>) => string,
): string {
  const lines = backlinks.slice(0, MAX_LISTED).map((b) => `· ${b.from.label} — "${b.context}"`);
  if (backlinks.length > MAX_LISTED) lines.push('· …');
  return [t('deleteWarning', { count: backlinks.length }), '', ...lines, '', t('deleteWarningConfirm')].join('\n');
}
