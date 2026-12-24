// The input of `write_reading_screen` (design 2026-12-22-spec-rewrite §5.6): one screen's reading
// layer. Shape only; what needs the database (piece keys, sections, existing rows) is checked by
// write-screen.ts before anything is written.
import 'server-only';
import { isHttpUrl } from '@canonspec/shared';
import { z } from 'zod';
import { idSchema, itemTypeSchema, versionReasonSchema } from '@/lib/mcp/write-schemas';

export const READING_LIMITS = { sections: 30, items: 200, parts: 50, acs: 400, questions: 100, dropped: 2000, sources: 100 } as const;

/** An item card's key: `A1`, `B12`, `ABC3`. */
export const ITEM_KEY = /^[A-Z]{1,3}\d+$/;
/**
 * A part's key: `BR-n` / `UI-n`, or an upper-case word (the reserved parts, `AC_CONTEXT`, or a key
 * of the agent's). One shaped like an item key (`B12`) is refused by write-screen.ts.
 */
export const PART_KEY = /^(?:(?:BR|UI)-\d+|[A-Z][A-Z0-9_]{1,30})$/;
/** An AC's key: `AC-3`, or a split of one, `AC-3.1`. */
export const AC_KEY = /^AC-\d+(?:\.\d+)?$/;
/** A BrSE question of the spec file (`Q3`, stored `<screenId>/Q3`). */
export const BRSE_QUESTION_KEY = /^Q\d+$/;
/** A spec issue found while rewriting (`I-2`, stored `<screenId>/I-2`). */
export const ISSUE_QUESTION_KEY = /^I-\d+$/;
const NODE_KEY = new RegExp(`${ITEM_KEY.source}|${PART_KEY.source}`);

const NAME_MAX = 2000;
const TEXT_MAX = 20000;

const pieceKey = z.string().min(1).max(300);
/** Exactly one of the two is required; write-screen.ts says which is missing. */
const src = {
  sources: z
    .array(pieceKey)
    .min(1)
    .max(READING_LIMITS.sources)
    .optional()
    .describe('The keys of the source pieces this was written from (get_source pieces[].key): the screen\'s own first, then the project\'s.'),
  added: z.string().trim().min(3).max(300).optional().describe('Instead of `sources`: why this is not in the source (3–300 characters).'),
};
const scalar = z.union([z.string().max(500), z.number()]).nullable().optional();
const AC_FIELD_MAX = 4000;
const QUESTION_MAX = 8000;
const ISSUE_TEXT_MAX = 4000;
const fraction = z.number().min(0).max(1);

const issueSideBase = { label: z.string().trim().min(1).max(100), quote: z.string().trim().min(1).max(2000) };
/** A spec issue: what the source says on each side, quoted, and why it matters. */
const issueSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  box: z
    .strictObject({ designKey: z.string().trim().min(1).max(200), x: fraction, y: fraction, w: fraction, h: fraction })
    .optional()
    .describe('Where on a design of the screen (designs[].key; x, y, w, h as fractions of the image).'),
  context: z.string().trim().min(1).max(ISSUE_TEXT_MAX),
  impact: z.string().trim().min(1).max(ISSUE_TEXT_MAX),
  sides: z
    .array(
      z.union([
        z.strictObject({ ...issueSideBase, piece: pieceKey.describe('A source piece key; the quote must be in its current text, and the question must name it in `sources`.') }),
        z.strictObject({ ...issueSideBase, url: z.string().url().max(2000).refine(isHttpUrl, 'must be an http(s) URL (http:// or https://)') }),
      ]),
    )
    .min(2)
    .max(6),
});

export const readingScreenInputSchema = z.strictObject({
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  screen: z.string().min(1).max(200).describe('The screen id (list_screens[].screenCode, e.g. sc0101).'),
  expectedFingerprint: z.string().length(16).optional().describe('get_screen_spec\'s contentFingerprint, or a previous write\'s newFingerprint.'),
  replace: z.boolean().optional().describe('true: the call is the whole reading layer of the screen; what it does not name is removed (see the tool description).'),
  reason: versionReasonSchema,
  fields: z
    .strictObject({ name: z.string().trim().min(1).max(NAME_MAX).optional(), description: z.string().max(TEXT_MAX).optional(), ...src })
    .optional()
    .describe('The screen\'s name and description.'),
  sections: z
    .array(z.strictObject({ code: z.string().trim().min(1).max(100), name: z.string().trim().min(1).max(NAME_MAX), ...src }))
    .max(READING_LIMITS.sections)
    .optional(),
  items: z
    .array(
      z.strictObject({
        key: z.string().regex(ITEM_KEY, 'an item key is 1–3 capital letters and a number (B1)'),
        name: z.strictObject({ vi: z.string().trim().min(1).max(NAME_MAX), ja: z.string().trim().min(1).max(NAME_MAX).optional() }),
        type: itemTypeSchema,
        section: z.string().trim().min(1).max(100).optional().describe('A section code, of this call or of the screen. Omitted: the row keeps its section.'),
        required: z.boolean().optional(),
        min: scalar,
        max: scalar,
        default: scalar,
        formatPlaceholder: z.string().max(500).nullable().optional(),
        logic: z.string().max(TEXT_MAX).describe('The description, 1–2 sentences (Markdown).'),
        facts: z.string().max(TEXT_MAX).optional().describe('Facts as a Markdown list (Default, Max length…). Omitted: none.'),
        gaps: z.string().max(TEXT_MAX).optional().describe('Spec gaps as a Markdown list. Omitted: none.'),
        noBox: z.string().trim().min(1).max(500).optional().describe('Why the item has no box on any design.'),
        ...src,
      }),
    )
    .max(READING_LIMITS.items)
    .optional(),
  parts: z
    .array(
      z.strictObject({
        key: z.string().regex(PART_KEY, 'a part key is a reserved part (ROLES, DEFAULTS, COMMON, ERRORS, RELATED, GLOSSARY, HISTORY, AC_CONTEXT), BR-n, UI-n or an upper-case word'),
        name: z.string().trim().min(1).max(NAME_MAX),
        logic: z.string().max(TEXT_MAX),
        section: z.string().trim().min(1).max(100).optional(),
        ...src,
      }),
    )
    .max(READING_LIMITS.parts)
    .optional(),
  acs: z
    .array(
      z.strictObject({
        key: z.string().regex(AC_KEY, 'an AC key is AC-n, or AC-n.m for a split'),
        title: z.string().trim().min(1).max(200),
        given: z.string().trim().min(1).max(AC_FIELD_MAX),
        when: z.string().trim().max(AC_FIELD_MAX).describe('May be empty.'),
        then: z.string().trim().min(1).max(AC_FIELD_MAX),
        target: z.string().regex(NODE_KEY, 'a target is an item or part key').describe('The one item or part key of this screen (or of this call) the AC tests; the AC goes in its section.'),
        waitQuestion: z
          .string()
          .trim()
          .min(1)
          .max(250)
          .optional()
          .describe('The question the AC waits on: Qn / I-n of this screen, a full key (sc0102/Q5) or Q-<number>.'),
        verify: z.enum(['auto', 'manual']).optional(),
        ...src,
      }),
    )
    .max(READING_LIMITS.acs)
    .optional(),
  questions: z
    .array(
      z.strictObject({
        key: z.string().regex(new RegExp(`${BRSE_QUESTION_KEY.source}|${ISSUE_QUESTION_KEY.source}`), 'a question key is Qn (from the spec file) or I-n (a spec issue)'),
        item: z.string().regex(NODE_KEY, 'an item or part key').optional().describe('The item (or part) the question is about. Omitted: the screen.'),
        body: z.string().trim().min(1).max(QUESTION_MAX),
        priority: z.enum(['high', 'normal', 'low']).optional().describe('I-n only: a Qn\'s priority follows the spec file.'),
        issue: issueSchema.optional().describe('A problem in the source: the quoted sides (2–6) and the impact.'),
        ...src,
      }),
    )
    .max(READING_LIMITS.questions)
    .optional(),
  dropped: z
    .array(z.strictObject({ piece: pieceKey, reason: z.string().trim().min(3).max(300) }))
    .max(READING_LIMITS.dropped)
    .optional()
    .describe('Pieces with nothing for a reader (a legend, an internal table), each with the reason.'),
});

export type ReadingScreenInput = z.input<typeof readingScreenInputSchema>;
export type IssueInput = z.output<typeof issueSchema>;
export type ParsedReadingScreenInput = z.output<typeof readingScreenInputSchema>;

/** A zod error as one line naming the entry: `items[3].key: …`. */
export function formatInputError(error: z.ZodError): string {
  const issue = error.issues[0];
  const where = issue.path.map((p, i) => (typeof p === 'number' ? `[${p}]` : `${i ? '.' : ''}${String(p)}`)).join('');
  return where ? `${where}: ${issue.message}` : issue.message;
}

// ---- write_reading_project: the project parts (shared specs, overview, actors, flows) ----

export const READING_PROJECT_LIMITS = { shared: 100, actors: 50, flows: 50, steps: 60, dropped: 2000 } as const;
/** A flow's key: lower-case words joined by `-` (`muon-sach`). */
export const FLOW_KEY = /^[a-z0-9][a-z0-9-]{1,60}$/;
const STEP_TEXT_MAX = 4000;

export const readingProjectInputSchema = z.strictObject({
  projectId: idSchema.describe('A project id from list_projects[].id.'),
  replace: z.boolean().optional().describe('true: the call is the whole reading layer of the project parts; what it does not name is removed (see the tool description).'),
  reason: versionReasonSchema,
  shared: z
    .array(
      z.strictObject({
        key: z.string().trim().min(1).max(200).describe('The shared spec\'s key in the spec folder (`_common/loan-rules`); a new key creates one.'),
        name: z.string().trim().min(1).max(NAME_MAX),
        logic: z.string().trim().min(1).max(TEXT_MAX).describe('The shared rule text (Markdown).'),
        ...src,
      }),
    )
    .max(READING_PROJECT_LIMITS.shared)
    .optional(),
  overview: z
    .strictObject({ body: z.string().trim().min(1).max(TEXT_MAX).describe('The project overview (Markdown).'), ...src })
    .optional(),
  actors: z
    .array(
      z.strictObject({
        key: z.string().trim().min(1).max(200).describe('The actor\'s key: the roles-table name its row was imported with (get_source shows the actor links); a new key creates one.'),
        name: z.string().trim().min(1).max(NAME_MAX),
        description: z.string().trim().max(TEXT_MAX).optional().describe('Omitted: none.'),
        ...src,
      }),
    )
    .max(READING_PROJECT_LIMITS.actors)
    .optional(),
  flows: z
    .array(
      z.strictObject({
        key: z.string().regex(FLOW_KEY, 'a flow key is lower-case letters, digits and "-" (muon-sach), 2–61 characters'),
        name: z.string().trim().min(1).max(NAME_MAX),
        purpose: z.string().trim().max(TEXT_MAX).optional().describe('Omitted: none.'),
        steps: z
          .array(
            z.strictObject({
              screen: z.string().min(1).max(200).optional().describe('A screen id of this project (list_screens[].screenCode).'),
              external: z.string().trim().min(1).max(NAME_MAX).optional().describe('Instead of `screen`: a step off the screens (its title).'),
              note: z.string().trim().max(STEP_TEXT_MAX).describe('What happens in the step, where it branches (may be empty).'),
            }),
          )
          .min(1)
          .max(READING_PROJECT_LIMITS.steps),
        ...src,
      }),
    )
    .max(READING_PROJECT_LIMITS.flows)
    .optional(),
  dropped: z
    .array(z.strictObject({ piece: pieceKey, reason: z.string().trim().min(3).max(300) }))
    .max(READING_PROJECT_LIMITS.dropped)
    .optional()
    .describe('Project pieces with nothing for a reader, each with the reason.'),
});

export type ReadingProjectInput = z.input<typeof readingProjectInputSchema>;
export type ParsedReadingProjectInput = z.output<typeof readingProjectInputSchema>;
