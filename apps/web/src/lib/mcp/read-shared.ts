import 'server-only';
import { z } from 'zod';
import { CHANGE_REQUEST_STATUSES } from '@canonspec/shared';

/** What a `changeRequest` annotation on a read means, worded once for every read tool. */
export const CHANGE_REQUEST_ANNOTATION_MEANING =
  'present = it is in that open change request: with `planned: true` a change is planned there and the current content is still approved; ' +
  'without it, it is being changed there and its content is not approved yet';

/** `changeRequest` on a read: present only while an open change request holds the subject. Omitted
 * otherwise, never null. `planned` only when true (CR proposed, or the member pending). */
export const changeRequestAnnotationSchema = z
  .object({
    code: z.string().describe('e.g. CR-3.'),
    status: z.enum(CHANGE_REQUEST_STATUSES),
    title: z.string(),
    planned: z
      .literal(true)
      .optional()
      .describe('A change is planned in that change request (it is proposed, or this member waits for its scope expansion): nothing was reopened, the current content is still approved.'),
  })
  .describe(`changeRequest ${CHANGE_REQUEST_ANNOTATION_MEANING}.`);

/** The one-line Markdown note a read puts above a held subject. `subject` e.g. "this screen". */
export function changeRequestBanner(cr: { code: string; status: string; title: string; planned?: true }, subject: string): string {
  const head = `> ${subject.charAt(0).toUpperCase()}${subject.slice(1)} is in ${cr.code} (${cr.status}) "${cr.title}"`;
  return cr.planned ? `${head}: a change is planned; the current content is still approved.` : `${head}: being changed, not approved yet.`;
}

// Shared by every read-tool registrar file (tools.ts, search-tools.ts) -- moved out of tools.ts
// when a second file needed them, so the two cannot drift on id limits or language errors.
// A sane length cap on every opaque id parameter -- cuids and UUIDs are both well under this,
// so it never rejects a real id, only pathological input.
const OPAQUE_ID_MAX_LENGTH = 200;
export const idSchema = z.string().min(1).max(OPAQUE_ID_MAX_LENGTH);

/** Resolve the language an agent asked to read in, against what the project actually writes.
 *
 * Defaults to the project's primary rather than to "vi": "vi" was the app's default locale, and
 * a project whose primary is Japanese has no reason to be answered in Vietnamese. An unknown
 * request is refused with the configured set named, because an agent given a bare rejection has
 * nothing to try next. */
export function resolveReadLanguage(
  requested: string | undefined,
  project: { languages: string[]; primaryLanguage: string },
): { ok: true; language: string } | { ok: false; error: string } {
  if (requested === undefined) return { ok: true, language: project.primaryLanguage };
  if (!project.languages.includes(requested)) {
    return { ok: false, error: `this project does not write spec content in "${requested}" -- it uses: ${project.languages.join(', ')}` };
  }
  return { ok: true, language: requested };
}
