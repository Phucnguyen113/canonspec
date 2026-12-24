// The bundle the CLI sends (design 7.2). One screen per bundle; project-level parts separately.
// Text fields are Markdown in the project's primary language, references `[@label](key:<externalKey>)`.
import { z } from 'zod';
import { IMAGE_MAX_BYTES } from '@/lib/design-ingest/html/limits';

const key = z.string().min(1).max(200);
const text = z.string().max(200_000);

const loc2 = z.object({ vi: z.string().max(2000), ja: z.string().max(2000).optional() });

const bbox = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });

export const MAX_IMAGE_BASE64 = Math.ceil((IMAGE_MAX_BYTES * 4) / 3) + 8;

const design = z.object({
  key,
  label: z.string().max(200),
  imageBase64: z.string().min(1).max(MAX_IMAGE_BASE64),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export const OLD_BUNDLE_MESSAGE = 'This bundle comes from an older canonspec CLI. Update it and import again.';

// Piece keys hold a file path and a heading slug, so they can be longer than a row key.
const pieceKey = z.string().min(1).max(1000);

// The source pieces the bundle was read from (design 2026-12-22-spec-rewrite §5.2), and on each
// element the keys of the pieces it came from.
const piece = z.object({
  key: pieceKey,
  kind: z.string().min(1).max(50),
  path: z.string().min(1).max(1000),
  lineStart: z.number().int().positive(),
  lineEnd: z.number().int().positive(),
  text,
});
const pieceRefs = z.array(pieceKey).max(20_000);

/** One CLI run: the requests of one import share `runId`. */
const sync = z.object({
  runId: z.uuid(),
  ref: z.string().max(500).optional(),
  commit: z.string().regex(/^[0-9a-f]{7,64}$/).optional(),
  dirty: z.boolean(),
  repoUrl: z.string().max(2000).optional(),
  folderPath: z.string().max(2000).optional(),
});

export type PieceInput = z.infer<typeof piece>;
export type SyncInput = z.infer<typeof sync>;

const itemSpec = z.object({
  required: z.boolean().optional(),
  default: z.string().max(2000).optional(),
  formatPlaceholder: z.string().max(2000).optional(),
  min: z.union([z.string(), z.number()]).optional(),
  max: z.union([z.string(), z.number()]).optional(),
  logic: text,
});

const item = z.object({
  key,
  section: z.string().max(100).optional(),
  name: loc2,
  type: z.string().max(100),
  designKey: key.optional(),
  bbox: bbox.optional(),
  spec: itemSpec,
  pieces: pieceRefs,
});

const rule = z.object({ key, name: z.string().max(2000), logic: text, pieces: pieceRefs });

const ac = z.object({
  key,
  section: z.string().max(100).optional(),
  given: text,
  when: text,
  then: text,
  targets: z.array(key),
  pieces: pieceRefs,
});

const question = z.object({
  key,
  body: text,
  answer: text.optional(),
  priority: z.string().max(50),
  status: z.string().max(50),
  itemKey: key.optional(),
  pieces: pieceRefs,
});

function knownPieces(pieces: PieceInput[], elements: [label: string, refs: string[]][], ctx: z.RefinementCtx) {
  noDuplicates('piece', pieces.map((p) => p.key), ctx);
  const have = new Set(pieces.map((p) => p.key));
  for (const [label, refs] of elements) {
    for (const k of refs) if (!have.has(k)) ctx.addIssue({ code: 'custom', message: `${label} names an unknown piece: ${k}` });
  }
}

function noDuplicates(label: string, keys: string[], ctx: z.RefinementCtx) {
  const seen = new Set<string>();
  for (const k of keys) {
    if (seen.has(k)) ctx.addIssue({ code: 'custom', message: `${label} key appears twice: ${k}` });
    seen.add(k);
  }
}

export const screenBundleSchema = z
  .object({
    format: z.literal('ssot'),
    formatVersion: z.literal(2, { error: OLD_BUNDLE_MESSAGE }),
    sync,
    pieces: z.array(piece).max(20_000),
    source: z.object({ path: z.string().max(1000), sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
    screen: z.object({
      screenId: z.string().min(1).max(200),
      name: z.string().min(1).max(500),
      version: z.string().max(100).optional(),
      designUrl: z.string().max(2000).optional(),
      description: text,
      pieces: pieceRefs,
    }),
    designs: z.array(design).max(50),
    sections: z.array(z.object({ code: z.string().min(1).max(100), name: z.string().max(2000), pieces: pieceRefs })).max(200),
    items: z.array(item).max(2000),
    rules: z.array(rule).max(2000),
    acs: z.array(ac).max(5000),
    questions: z.array(question).max(5000),
  })
  .superRefine((b, ctx) => {
    noDuplicates('item/rule', [...b.items.map((i) => i.key), ...b.rules.map((r) => r.key)], ctx);
    noDuplicates('design', b.designs.map((d) => d.key), ctx);
    noDuplicates('section', b.sections.map((s) => s.code), ctx);
    noDuplicates('ac', b.acs.map((a) => a.key), ctx);
    noDuplicates('question', b.questions.map((q) => q.key), ctx);
    knownPieces(
      b.pieces,
      [
        ['screen', b.screen.pieces],
        ...b.sections.map((s): [string, string[]] => [`section ${s.code}`, s.pieces]),
        ...b.items.map((i): [string, string[]] => [`item ${i.key}`, i.pieces]),
        ...b.rules.map((r): [string, string[]] => [`rule ${r.key}`, r.pieces]),
        ...b.acs.map((a): [string, string[]] => [`ac ${a.key}`, a.pieces]),
        ...b.questions.map((q): [string, string[]] => [`question ${q.key}`, q.pieces]),
      ],
      ctx,
    );
  });

export type ScreenBundle = z.infer<typeof screenBundleSchema>;

export const projectBundleSchema = z
  .object({
    sharedSpecs: z.array(z.object({ key, name: z.string().max(2000), logic: text, pieces: pieceRefs })).max(500),
    overview: z
      .object({
        body: text,
        actors: z.array(z.object({ name: z.string().min(1).max(500), description: z.string().max(20_000).optional(), pieces: pieceRefs })).max(200),
        pieces: pieceRefs,
      })
      .optional(),
    sync,
    // The project bundle has no `formatVersion`: a version-1 one is told apart by having no pieces.
    pieces: z.array(piece, { error: (issue) => (issue.input === undefined ? OLD_BUNDLE_MESSAGE : undefined) }).max(20_000),
    /** The files read; `complete` when they are every shared file of the folder. */
    files: z.array(z.string().min(1).max(1000)).max(5000),
    complete: z.boolean(),
  })
  .superRefine((b, ctx) => {
    noDuplicates('shared spec', b.sharedSpecs.map((s) => s.key), ctx);
    noDuplicates('actor', (b.overview?.actors ?? []).map((a) => a.name.trim()), ctx);
    knownPieces(
      b.pieces,
      [
        ...b.sharedSpecs.map((s): [string, string[]] => [`shared spec ${s.key}`, s.pieces]),
        ['overview', b.overview?.pieces ?? []],
        ...(b.overview?.actors ?? []).map((a): [string, string[]] => [`actor ${a.name}`, a.pieces]),
      ],
      ctx,
    );
  });

export type ProjectBundle = z.infer<typeof projectBundleSchema>;

// Tells a version-1 bundle apart before the full parse, so its one message is not buried under
// an issue for every field version 2 added. It wraps the whole tool input, not only `bundle`: a
// version-1 CLI also sends arguments the tool no longer takes (`force`).
function refusingOld<T extends z.ZodType>(isOld: (bundle: Record<string, unknown>) => boolean, input: T) {
  return z.preprocess((value, ctx) => {
    const bundle = (value as { bundle?: unknown } | null | undefined)?.bundle;
    if (typeof bundle !== 'object' || bundle === null || !isOld(bundle as Record<string, unknown>)) return value;
    ctx.addIssue({ code: 'custom', message: OLD_BUNDLE_MESSAGE });
    return z.NEVER;
  }, input);
}

export const refusingOldScreenBundle = <T extends z.ZodType>(input: T) => refusingOld((b) => b.formatVersion === 1, input);
export const refusingOldProjectBundle = <T extends z.ZodType>(input: T) => refusingOld((b) => b.pieces === undefined, input);
