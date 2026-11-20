import { localModeEnabled } from '@/lib/local-mode-core';

export const REOPEN_NOTE_REQUIRED_ERROR = "A note is required to reopen: it becomes the change request's reason.";

/** Reopening makes a one-member change request whose reason is the note. On a team server the
 * note is required; in local mode it stays optional. Returns the refusal, or null. */
export function reopenNoteError(
  action: string,
  note: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string | null {
  if (action !== 'reopen') return null;
  if ((note ?? '').trim() !== '') return null;
  return localModeEnabled(env) ? null : REOPEN_NOTE_REQUIRED_ERROR;
}
