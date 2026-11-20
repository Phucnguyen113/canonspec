import 'server-only';
import { z } from 'zod';
import { CHANGE_REQUEST_STATUSES } from '@canonspec/shared';

/** `changeRequest` on a read: present only while an open change request holds the subject, so its
 * content is not approved yet. Omitted otherwise, never null. */
export const changeRequestAnnotationSchema = z
  .object({
    code: z.string().describe('e.g. CR-3.'),
    status: z.enum(CHANGE_REQUEST_STATUSES),
    title: z.string(),
  })
  .describe('Present = this is being changed in that open change request and its content is not approved yet.');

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
