// Shared zod schemas for MCP write tools (2026-08-27-mcp-write-tools, phase 3). MCP is a
// machine surface, not a browser form -- every string field gets a `.max()` cap (uncapped
// Loc/logic strings amplify into full-snapshot SpecRevision rows and per-write re-hash cost),
// and a value an agent names must actually say something, even though the shared cores
// underneath stay exactly as permissive as the UI always was (see spec-detail-core.ts's own
// comments). That asymmetry is deliberate: pushing MCP-only strictness into a core would
// regress the UI form, which legitimately saves partial and empty text today.
import 'server-only';
import { z } from 'zod';
import { ITEM_TYPES, SPEC_SCOPES, missingLanguages, type ItemType } from '@canonspec/shared';
import { NODE_STATUSES } from '@/lib/node-dto';

// A sane length cap on every opaque id parameter -- same posture as tools.ts's idSchema
// (cuids and UUIDs are both well under this; Screen/Node/Section ids are cuids, Design ids
// are randomUUID()s -- never `.cuid()`/`.uuid()`).
const OPAQUE_ID_MAX_LENGTH = 200;
export const idSchema = z.string().min(1).max(OPAQUE_ID_MAX_LENGTH);

// Which languages are valid is a per-project fact, so it cannot live in a schema registered once
// at server start. These check the SHAPE -- a map of language code to capped text -- and the
// language set is checked at call time against the project (assertLocLanguages below), which is
// also the only place an error can name what that project actually writes in.
const NAME_MAX_LENGTH = 2000;
export const locSchema = z.record(z.string(), z.string().max(NAME_MAX_LENGTH));

// Larger cap than locSchema -- logic bodies are prose, names are labels.
const LOGIC_MAX_LENGTH = 20000;
export const logicLocSchema = z.record(z.string(), z.string().max(LOGIC_MAX_LENGTH));

/**
 * Check a submitted value's languages against the project's, and how complete it has to be.
 *
 * `create` demands every configured language, non-empty: an agent minting new content should not
 * leave half-translated rows for a person to find. `patch` demands only that the languages named
 * are ones the project writes in -- the cores merge a patch into the stored value, so a language
 * left out is left alone rather than deleted, and an agent fixing a typo in one language does not
 * have to invent translations for the rest.
 *
 * Unknown languages are refused in both modes. That is the part worth keeping strict: `jp` for
 * `ja` is the kind of typo that otherwise writes a key nothing will ever read.
 */
export function assertLocLanguages(
  loc: Record<string, string>,
  config: { languages: string[]; primaryLanguage: string },
  mode: 'create' | 'patch',
): string | null {
  const unknown = Object.keys(loc).filter((language) => !config.languages.includes(language));
  if (unknown.length > 0) {
    return `not a language this project writes in: ${unknown.join(', ')} -- it uses: ${config.languages.join(', ')}`;
  }

  // Blank in either mode. A patch merges, so naming a language with an empty string is the one
  // way an agent can delete text -- and through update_shared_spec it deletes on every consumer
  // at once. Clearing a translation is a real thing to want, but not something worth allowing by
  // accident, and there is no way to tell an intended clear from a mistake in this shape.
  const blank = Object.keys(loc).filter((language) => !loc[language]?.trim());
  if (blank.length > 0) {
    return `these languages were sent empty: ${blank.join(', ')} -- send text, or leave the language out to keep what is stored`;
  }

  if (mode === 'patch') {
    return Object.keys(loc).length === 0 ? 'name at least one language to change' : null;
  }
  const missing = missingLanguages(loc, config.languages);
  return missing.length > 0 ? `every language this project writes in must be filled in: missing ${missing.join(', ')}` : null;
}

// z.enum (not .refine) so the vocabulary reaches the tool's JSON schema: an agent sees the valid
// values while composing a call instead of learning them from a rejected one. ITEM_TYPES is typed
// ItemType[] rather than a tuple, hence the cast -- the runtime values are the constant itself.
export const itemTypeSchema = z.enum(ITEM_TYPES as [ItemType, ...ItemType[]], {
  error: `must be one of: ${ITEM_TYPES.join(', ')}`,
});

export const nodeStatusSchema = z.enum(NODE_STATUSES);

export const specScopeSchema = z.enum(SPEC_SCOPES);

// `computeContentFingerprint` always slices to 16 hex chars (agent-spec/build-input.ts).
export const expectedFingerprintSchema = z
  .string()
  .length(16)
  .describe('The contentFingerprint from a prior get_screen_spec call, or a previous write tool\'s returned newFingerprint.');

// Kept on the screen's version (2026-11-20 screen versions); record.ts enforces the same 500.
export const versionReasonSchema = z
  .string()
  .max(500)
  .optional()
  .describe('Why this change was made, in a few words (e.g. the request it comes from). Kept with the screen\'s version history.');

// SharedSpec.updatedAt.toISOString() -- a SEPARATE optimistic-lock axis from
// expectedFingerprint (2026-08-29-shared-spec-reuse, phase 7): a shared-spec update fans out
// across N screens, none of which has an expectedFingerprint covering the other N-1. No fixed
// length like the fingerprint's hex slice (an ISO timestamp), just a sane upper bound.
export const expectedSharedSpecVersionSchema = z
  .string()
  .min(1)
  .max(40)
  .describe(
    'The updatedAt value from create_shared_spec\'s or a prior update_shared_spec\'s response for this shared spec ' +
      '-- required so a stale read can never silently overwrite a fan-out someone else already applied.',
  );

const SHORT_FIELD_MAX_LENGTH = 500;
export const shortFieldSchema = z.string().trim().max(SHORT_FIELD_MAX_LENGTH);

// Finite numbers ONLY -- NO `.min(0)/.max(1)`. Real stored anchors are legitimately out of
// range (extract.ts produces unclamped fractions for out-of-frame Figma nodes), and the read
// side (get_screen_spec) deliberately exposes bbox unclamped for the same reason -- a range
// constraint here would make read-then-write-back-unchanged impossible for exactly those
// items. Range is nominal, not promised; the suggested-only anchor status is the moderation
// layer, not this schema.
export const bboxSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite(),
  h: z.number().finite(),
});

// Comment bodies and review notes are short prose, not labels -- larger cap than
// shortFieldSchema but nowhere near logic's.
export const PROSE_FIELD_MAX_LENGTH = 5000;
export const proseFieldSchema = z.string().trim().min(1).max(PROSE_FIELD_MAX_LENGTH);
