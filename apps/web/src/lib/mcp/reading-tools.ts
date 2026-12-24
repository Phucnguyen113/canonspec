// The reading layer tools (design 2026-12-22-spec-rewrite §5.6): what an agent reads and writes
// when it rewrites a screen (or the project parts) from the source pieces of a spec folder.
// `get_source` reads the pieces of one scope with the links on them and where the reading layer
// stands against them (stale, not shown, not rewritten). `check_reading` runs the reading checks of a
// screen or the project parts. `write_reading_screen` writes one screen's reading layer in one call.
// `ack_source_change` keeps the text of a stale element and confirms its links (an ack a person
// reviews later: `list_source_acks`, `mark_source_acks_reviewed`); `revert_to_verbatim` gives
// elements back to the file.
import 'server-only';
import { revalidatePath } from 'next/cache';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { sourceUrl } from '@canonspec/shared';
import type { SessionUser } from '@/lib/auth-guard';
import { mcpAuthorize } from '@/lib/mcp/authorize';
import { makeToolGuard } from '@/lib/mcp/tool-guard';
import { mapCoreError } from '@/lib/mcp/write-tools';
import { businessError } from '@/lib/mcp/write-guards';
import { idSchema } from '@/lib/mcp/write-schemas';
import { prisma, type PrismaTx } from '@/lib/prisma';
import { ACK_NOTE_MIN, ackSourceChange, listSourceAcks, markSourceAcksReviewed, type AckResult, type SourceAckView } from '@/lib/reading/ack';
import { elementKeySchema } from '@/lib/reading/element-keys';
import type { RefreshedStale } from '@/lib/reading/owned-links';
import { revertToVerbatim, type RevertResult } from '@/lib/reading/revert';
import { classifySpecWriteError } from '@/lib/spec-write/errors';
import { newestFinishedSync, readingStatus, scopeSource, type ScopePiece, type StaleDetail } from '@/lib/reading/status';
import { TX_TIMEOUT_MS } from '@/lib/reading/tx-timeout';
import type { LinkMode } from '@/lib/source/links';
import { CHECK_IDS, runProjectReadingChecks, runReadingChecks, type CheckResult } from '@/lib/reading/checks';
import { READING_LIMITS, READING_PROJECT_LIMITS, readingProjectInputSchema, readingScreenInputSchema } from '@/lib/reading/write-schema';
import { writeReadingProjectCore, type ReadingProjectResult } from '@/lib/reading/write-project';
import { writeReadingScreenCore, type ReadingScreenResult } from '@/lib/reading/write-screen';

const LINK_MODES = ['verbatim', 'rewritten', 'dropped', 'added'] as const satisfies readonly LinkMode[];

const stalePiece = z.object({
  scope: z.string(),
  key: z.string(),
  removed: z.boolean(),
  oldText: z.string().nullable(),
  newText: z.string().nullable(),
  oldCommit: z.string().nullable(),
  newCommit: z.string().nullable(),
});
const staleDetail = z.object({ kind: z.string(), key: z.string(), screen: z.string().nullable(), pieces: z.array(stalePiece) }) satisfies z.ZodType<Omit<StaleDetail, 'elementId'>>;

const pieceView = z.object({
  scope: z.string(),
  key: z.string(),
  kind: z.string(),
  path: z.string(),
  lineStart: z.number(),
  lineEnd: z.number(),
  text: z.string(),
  hash: z.string(),
  removed: z.boolean(),
  url: z.string().nullable(),
  links: z.array(z.object({ kind: z.string(), key: z.string(), mode: z.enum(LINK_MODES), current: z.boolean() })),
});
export type SourcePieceView = z.infer<typeof pieceView>;

const getSourceOutput = z.object({
  scope: z.string(),
  sync: z.object({ commit: z.string().nullable(), ref: z.string().nullable(), repoUrl: z.string().nullable(), finishedAt: z.string() }).nullable(),
  pieces: z.array(pieceView),
  stale: z.array(staleDetail),
  counts: z.object({ pieces: z.number(), stale: z.number(), notShown: z.number(), notRewritten: z.number(), dropped: z.number() }),
});
export type GetSourceResult = z.infer<typeof getSourceOutput>;

const finding = z.object({ check: z.enum(CHECK_IDS), key: z.string(), message: z.string() });
const checkResult = z.object({
  errors: z.array(finding),
  warnings: z.array(finding),
  counts: z.object({
    cards: z.number(),
    parts: z.number(),
    acs: z.number(),
    acsTestableNow: z.number(),
    issues: z.number(),
    stale: z.number(),
    staleDropped: z.number(),
    notShown: z.number(),
    notRewritten: z.number(),
    acksWaitingReview: z.number(),
  }),
}) satisfies z.ZodType<CheckResult>;
const done = (sc: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(sc) }], structuredContent: sc as Record<string, unknown> });
/** Runs a reading core in one transaction; a refusal comes back as the tool's business error. */
async function inTx<T extends object>(fn: (tx: PrismaTx) => Promise<T>, logContext: string) {
  try {
    const data = await prisma.$transaction(fn, { timeout: TX_TIMEOUT_MS });
    return { ok: true as const, data };
  } catch (err) {
    return { ok: false as const, result: mapCoreError(classifySpecWriteError(err, logContext)) };
  }
}

const screenParam = z.string().min(1).max(200);
const sourceAckView = z.object({
  id: z.string(),
  elementKind: z.string(),
  elementKey: z.string(),
  pieceKey: z.string(),
  fromHash: z.string().nullable(),
  toHash: z.string(),
  note: z.string(),
  via: z.string(),
  actorName: z.string().nullable(),
  createdAt: z.string(),
  reviewedAt: z.string().nullable(),
}) satisfies z.ZodType<SourceAckView>;

export function registerReadingTools(server: McpServer, actor: SessionUser): void {
  registerReadingReads(server, actor);
  registerReadingWrites(server, actor);
}

function registerReadingReads(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor, 'read');

  server.registerTool(
    'get_source',
    {
      title: 'Read the source pieces of a screen or the project',
      description:
        'The source pieces `canonspec import` stored for one screen (`screen`: its screen id, e.g. sc0101, as list_screens[].screenCode shows it) ' +
        'or, with `screen` omitted, for the project parts (shared specs, overview, roles, screen flow). Each piece: key, kind, file `path` and lines, ' +
        '`text`, `hash`, `removed` (gone from the file), `url` (its lines at the commit of the import that last changed it, when the repository URL is known; null for a removed piece and ' +
        'for one last changed by an import of uncommitted files), ' +
        '`scope` (the screen id; `\'\'` for a project piece a screen element was written from, listed when that element is stale), ' +
        'and the elements linked to it (`links[]`: element kind and key, link mode, `current` = the link was written at the piece\'s present text; ' +
        'a `dropped` link has kind `none`). ' +
        '`stale`: rewritten elements whose source changed since they were written (`screen`: the element\'s screen id, null for a project element; ' +
        'a screen lists its own elements also when the changed piece is a project one), each changed piece with its `scope`, `oldText` (at the link\'s write; null when unknown) ' +
        'and `newText` (now; null when removed) and the commits of both. ' +
        '`filter`: `all` (default), `stale` (the pieces of stale elements and of stale dropped links), `uncovered` (pieces nothing shows, and, ' +
        'once the scope has a rewritten element, pieces still shown only verbatim). ' +
        '`counts` are for the whole scope whatever the filter: `pieces` still in the file, stale elements, not shown, not rewritten, dropped. ' +
        '`sync` is the newest finished import (null before the first one).',
      inputSchema: z.strictObject({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        screen: z.string().min(1).max(200).optional().describe('A screen id (list_screens[].screenCode, e.g. sc0101). Omit for the project parts.'),
        filter: z.enum(['all', 'stale', 'uncovered']).default('all'),
      }),
      outputSchema: getSourceOutput,
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('get_source', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;
        const scope = input.screen ?? '';
        const result = await prisma.$transaction(async (tx): Promise<GetSourceResult | null> => {
          const args = { projectId: input.projectId, scope };
          const source = await scopeSource(tx, args);
          const { pieces } = source;
          if (scope && !pieces.length && !(await tx.screen.findFirst({ where: { projectId: input.projectId, screenId: scope }, select: { id: true } }))) return null;
          const status = await readingStatus(tx, args, source);
          const sync = await newestFinishedSync(tx, input.projectId);

          // Pieces are named by scope and key: a project piece's key may repeat a screen's.
          const id = (p: { scope: string; key: string }) => `${p.scope}\u0000${p.key}`;
          const stalePieces = new Set(status.stale.flatMap((s) => s.pieces.map(id)));
          const wanted =
            input.filter === 'uncovered' ? new Set([...status.notShown, ...status.notRewritten].map((key) => id({ scope, key })))
            : input.filter === 'stale' ? new Set([...stalePieces, ...status.dropped.filter((d) => d.stale).map((d) => id({ scope, key: d.key }))])
            : null;
          // Another scope's piece is shown only when one of this scope's stale elements names it.
          const shown: ScopePiece[] = [...pieces, ...source.linked.filter((p) => stalePieces.has(id(p)))];
          return {
            scope,
            sync: sync && { commit: sync.commit, ref: sync.ref, repoUrl: sync.repoUrl, finishedAt: sync.finishedAt!.toISOString() },
            pieces: shown
              .filter((p) => !wanted || wanted.has(id(p)))
              .map((p) => ({
                scope: p.scope,
                key: p.key,
                kind: p.kind,
                path: p.path,
                lineStart: p.lineStart,
                lineEnd: p.lineEnd,
                text: p.text,
                hash: p.hash,
                removed: p.removed,
                // At the commit of the import that wrote the piece's text: the newest one may not have read its file.
                url: p.removed ? null : sourceUrl({ repoUrl: sync?.repoUrl ?? null, commit: p.pin.commit, path: p.path, lineStart: p.pin.lineStart, lineEnd: p.pin.lineEnd }),
                links: p.links.map(({ kind, key, mode, current }) => ({ kind, key, mode, current })),
              })),
            // `elementId` is a row id: the tools name an element by kind and key.
            stale: status.stale.map(({ kind, key, screen, pieces }) => ({ kind, key, screen, pieces })),
            counts: {
              pieces: pieces.filter((p) => !p.removed).length,
              stale: status.stale.length,
              notShown: status.notShown.length,
              notRewritten: status.notRewritten.length,
              dropped: status.dropped.length,
            },
          };
        });
        if (!result) return businessError(`unknown screen "${scope}" in this project: use a screenCode from list_screens`);
        return done(result);
      }),
  );
  server.registerTool(
    'check_reading',
    {
      title: 'Run the reading checks of a screen or the project',
      description:
        'The deterministic checks of the reading layer, as every reading write runs them, for one screen (`screen`: its screen id, e.g. sc0101) ' +
        'or, with `screen` omitted, for the project parts (shared specs, overview, actors, flows: coverage and the text checks only). ' +
        '`errors` (a write that would leave one is refused; on stored data they appear only after a source change): `own-pieces` (an owned item X is ' +
        "written from item:X, an AC-n or AC-n.m from AC-n, a Qn from Qn, when that piece is in the file), `issue-quote` (each quoted side of a spec " +
        "issue is in its piece's text at the pinned hash). `warnings`: `coverage` (once the screen has a rewritten element: each piece not shown, " +
        "or shown only verbatim), `one-target` (an AC has one target, in the target's section), `card-ac-or-gap` (a card has an AC or a spec gap), " +
        '`split-numbering` (an AC written from AC-n is keyed AC-n or AC-n.m), `japanese-meaning` (Japanese in reading text is followed in its sentence ' +
        'by its meaning in Latin letters in parentheses), `bare-screen-ref` ("màn này", "màn chi tiết", … or a screen id without its name), ' +
        '`duplicate-text` (the same sentence in two elements), `item-box` (a card with no box and no noBox reason), `wait-question` (an AC waits on a ' +
        'closed question). Each finding: check, key (the element or piece), message. `counts`: cards, parts, ACs, ACs testable now ' +
        '(waiting on no open question), spec issues, stale elements, dropped pieces whose text changed (`staleDropped`), pieces not shown and not ' +
        'rewritten, and acknowledged source changes no person ' +
        'has reviewed yet (`acksWaitingReview`: the screen\'s; without `screen`, the whole project\'s; list them with list_source_acks). Reads only.',
      inputSchema: z.strictObject({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        screen: z.string().min(1).max(200).optional().describe('A screen id (list_screens[].screenCode, e.g. sc0101). Omit for the project parts.'),
      }),
      outputSchema: checkResult,
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('check_reading', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;
        const result = await prisma.$transaction(async (tx): Promise<CheckResult | null> => {
          if (input.screen === undefined) return runProjectReadingChecks(tx, input.projectId);
          const screen = await tx.screen.findUnique({ where: { projectId_screenId: { projectId: input.projectId, screenId: input.screen } }, select: { id: true } });
          return screen && runReadingChecks(tx, { projectId: input.projectId, screenDbId: screen.id });
        });
        if (!result) return businessError(`unknown screen "${input.screen}" in this project: use a screenCode from list_screens`);
        return done(result);
      }),
  );
  server.registerTool(
    'list_source_acks',
    {
      title: 'List acknowledged source changes',
      description:
        'The source changes an agent or a person acknowledged with ack_source_change (the reading text was kept, the link moved to the new source text), ' +
        'oldest first: for the whole project, or one screen\'s (`screen`: its screen id; its elements and dropped pieces). `waiting: true`: only those ' +
        'no person has reviewed yet (the count check_reading gives as `acksWaitingReview`). Each ack: `id` (for mark_source_acks_reviewed), ' +
        '`elementKind` and `elementKey` (`<screenId>/<key>` for a screen\'s element, a question by its full key; the screen id for its fields; ' +
        '`dropped` and `<screenId>/<piece>` for a dropped piece), `pieceKey`, `fromHash` (the text the link was written at) and `toHash` ' +
        "(the text acknowledged; '' when the piece was removed from the file), `note`, `via` (`agent` or `ui`), `actorName`, `createdAt`, `reviewedAt`. " +
        'Report the acks you made to the person with this list. Reads only.',
      inputSchema: z.strictObject({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        screen: screenParam.optional().describe('A screen id (list_screens[].screenCode, e.g. sc0101). Omit for the whole project.'),
        waiting: z.boolean().optional().describe('Only the acks no person has reviewed yet.'),
      }),
      outputSchema: z.object({ acks: z.array(sourceAckView) }),
      annotations: { readOnlyHint: true },
    },
    async (input) =>
      guard('list_source_acks', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, [], 'unknown project id');
        if (!gate.ok) return gate.result;
        const r = await inTx((tx) => listSourceAcks(tx, input), 'listSourceAcks');
        return r.ok ? done(r.data) : r.result;
      }),
  );
}

const refreshedStale = z.object({ kind: z.string(), key: z.string(), pieces: z.array(z.string()) }) satisfies z.ZodType<RefreshedStale>;
const writeReadingScreenOutput = z.object({
  newFingerprint: z.string(),
  written: z.array(z.object({ kind: z.string(), key: z.string(), action: z.enum(['created', 'updated']) })),
  deleted: z.array(z.object({ kind: z.string(), key: z.string(), why: z.enum(['replace', 'covered']) })),
  notShown: z.array(z.string()),
  reimport: z.string().nullable(),
  refreshedStale: z.array(refreshedStale),
  clearedWaits: z.array(z.object({ ac: z.string(), question: z.string() })),
  check: checkResult,
}) satisfies z.ZodType<ReadingScreenResult>;

const writeReadingProjectOutput = z.object({
  written: z.array(z.object({ kind: z.enum(['shared', 'overview', 'actor', 'flow']), key: z.string(), action: z.enum(['created', 'updated']) })),
  deleted: z.array(z.object({ kind: z.enum(['shared', 'overview', 'actor', 'flow', 'dropped']), key: z.string(), why: z.literal('replace') })),
  notShown: z.array(z.string()),
  reimport: z.string().nullable(),
  refreshedStale: z.array(refreshedStale),
  check: checkResult,
}) satisfies z.ZodType<ReadingProjectResult>;

function registerReadingWrites(server: McpServer, actor: SessionUser): void {
  const guard = makeToolGuard(actor, 'write');

  server.registerTool(
    'write_reading_screen',
    {
      title: "Write a screen's reading layer in one call",
      description:
        'Writes the readable version of one screen (`screen`: its screen id) from the source pieces `canonspec import` stored (get_source), in one ' +
        'transaction: the screen\'s `fields` (name, description), `sections` (by code), `items` (item cards by key, e.g. B1: Vietnamese name, ' +
        'Japanese label `name.ja` kept when omitted, type, section, the 1–2 sentence `logic`, `facts` and `gaps` as Markdown lists, `noBox`), and ' +
        '`parts` (screen parts: ROLES, DEFAULTS, COMMON, ERRORS, RELATED, GLOSSARY, HISTORY, AC_CONTEXT, BR-n, UI-n or another upper-case key), ' +
        '`acs` (AC-n or a split AC-n.m: title, given / when / then, exactly one `target` item or part key, the AC going in its section; ' +
        '`waitQuestion`: the question it waits on, Qn / I-n of this screen, a full key or Q-<number>) and `questions` (`Qn`: a question of the ' +
        'spec file, whose body and item you rewrite while its status, answer and priority keep following the file (no `priority` on a Qn); `I-n`: ' +
        'a spec issue you found, created open with the next question number, `priority` optional; `issue`: title, context, impact and 2–6 quoted sides, each from a piece (the quote must be ' +
        'in its current text, whitespace aside, and the question must name the piece in `sources`) or a URL; `box` on a design of the screen). ' +
        'Text goes in the project\'s primary language. Each element is upserted by its key, taking over the existing row (its id, comments, box and ' +
        'history stay; its verbatim links to pieces the call does not name stay, so those pieces show as not rewritten yet); an item keeps `required`, `min`, `max`, `default`, `formatPlaceholder` and its section when omitted, and has no facts, gaps ' +
        'or noBox reason unless given. Each element gives exactly one of `sources` (the piece keys it was written from: the screen\'s own pieces ' +
        'first, then the project\'s; never `Qn#state` or `meta:version`, which always follow the file) or `added` (why it is not in the source). ' +
        '`dropped`: the screen\'s pieces with nothing for a reader, each with the reason (a project piece: write_reading_project). From then on an import never changes these elements; when one of their ' +
        'pieces changes they show as stale in get_source. Verbatim rows whose pieces are now all covered by rewritten or dropped ones are deleted ' +
        '(`deleted`, why `covered`). `replace: true`: the call is the whole reading layer of the screen: rewritten sections, items, parts, ACs and I-n ' +
        'questions it does not name are deleted, a rewritten Qn it does not name follows the file again (its spec issue goes), the dropped pieces it does not list are no longer dropped, and if it gives no `fields` the screen\'s fields go ' +
        'back to following the file (`deleted`, why `replace`). A deleted element is not rebuilt on the spot: its pieces are in `notShown` until ' +
        'the next import recreates them verbatim (`reimport` gives the command when this call deleted such an element). All or nothing: an error names the entry (`items[3]: …`) and ' +
        'nothing is stored. Recorded as one screen version (source `rewrite`, with `reason`). `written` is in input order (fields, sections, ' +
        'items, parts, acs, questions). `refreshedStale`: elements that were stale (get_source `stale`) and that this call made current by naming ' +
        'their changed pieces again (kind, key, pieces); an element there that you carried forward without reading the change needs a second look. ' +
        '`clearedWaits`: ACs (`<screenId>/<key>` on another screen) left waiting on nothing because this call deleted the spec issue they waited on. ' +
        `\`check\`: the reading checks of the screen after the write (as check_reading), with counts; a write that would leave an error finding (own-pieces: item X not written from item:X, AC-n or AC-n.m not from AC-n, Qn not from Qn; issue-quote) is refused whole, with \`check failed: <check> <key>: <message>; …\`. Limits: ${READING_LIMITS.sections} sections, ` +
        `${READING_LIMITS.items} items, ${READING_LIMITS.parts} parts, ${READING_LIMITS.acs} acs, ${READING_LIMITS.questions} questions, ${READING_LIMITS.dropped} dropped per call. Needs the editor role. ` +
        '`expectedFingerprint` (optional): get_screen_spec\'s contentFingerprint; refused when the screen changed since. If the transport fails ' +
        'after this call, the write may have committed: re-read with get_source before retrying.',
      inputSchema: readingScreenInputSchema,
      outputSchema: writeReadingScreenOutput,
    },
    async (input) =>
      guard('write_reading_screen', { projectId: input.projectId, screen: input.screen }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const result = await writeReadingScreenCore(actor, input);
        if (!result.success) return mapCoreError(result.error);
        revalidatePath('/', 'layout');
        return done(result.data);
      }),
  );

  server.registerTool(
    'write_reading_project',
    {
      title: "Write the project parts' reading layer in one call",
      description:
        'Writes the readable version of the project parts from the project pieces `canonspec import` stored (get_source without `screen`: ' +
        '`_common/*`, `docs/*`), in one transaction: `shared` (shared specs by their key in the folder, e.g. `_common/loan-rules`: name and ' +
        'logic; a new key creates one with the next CS code; the new text also goes to every item linked to the shared spec, and an approved ' +
        'screen among them refuses the call), `overview` (the project overview body), `actors` (by key: the roles-table name the actor was ' +
        'imported with; a new key creates one, last) and `flows` (by key, lower-case words joined by "-": name, purpose and 1–60 steps, each a ' +
        '`screen` of the project (its screen id) or an `external` step off the screens (its title), with a `note`; `docs/screen-flow.md` becomes ' +
        'one or more linear flows, the notes saying where it branches; the steps replace the flow\'s steps in order, step i keeping the i-th ' +
        'step\'s row and users). Text goes in the project\'s primary language; other languages of an existing row stay. Each element gives ' +
        'exactly one of `sources` (project piece keys it was written from) or `added` (why it is not in the source); `dropped`: project pieces ' +
        'with nothing for a reader, each with the reason. From then on an import never changes these elements; when one of their pieces ' +
        'changes they show as stale in get_source. `replace: true`: the call is the whole reading layer of the project parts: rewritten shared ' +
        'specs, actors and flows it does not name are deleted, the overview goes back to following the file when it gives no `overview`, and ' +
        'dropped pieces it does not list are no longer dropped (`deleted`, why `replace`); a shared spec with linked items, an actor used by a ' +
        'step of a flow that stays, and a member of an open change request are never deleted (the call is refused, naming them). A deleted ' +
        'shared spec or actor imported from the files comes back verbatim with the next import (`reimport` gives the command); a deleted flow does not. An approved ' +
        'overview (for the overview and actors) or flow refuses the call. All or nothing: an error names the entry (`flows[0].steps[1].screen: ' +
        '…`) and nothing is stored. `refreshedStale`: elements that were stale and that this call made current by naming their changed pieces ' +
        'again (kind, key, pieces). `check`: the reading checks of the project parts after the write (as check_reading without `screen`). ' +
        `Limits: ${READING_PROJECT_LIMITS.shared} shared, ${READING_PROJECT_LIMITS.actors} actors, ${READING_PROJECT_LIMITS.flows} flows, ` +
        `${READING_PROJECT_LIMITS.dropped} dropped per call. Needs the editor role. If the transport fails after this call, the write may ` +
        'have committed: re-read with get_source before retrying.',
      inputSchema: readingProjectInputSchema,
      outputSchema: writeReadingProjectOutput,
    },
    async (input) =>
      guard('write_reading_project', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const result = await writeReadingProjectCore(actor, input);
        if (!result.success) return mapCoreError(result.error);
        revalidatePath('/', 'layout');
        return done(result.data);
      }),
  );

  server.registerTool(
    'ack_source_change',
    {
      title: 'Acknowledge a source change that does not change the reading text',
      description:
        'For a stale element (get_source `stale`) whose reading text still says what the changed source says (a typo fixed, a sentence reworded ' +
        'with the same meaning), confirm its links instead of rewriting it. `elements`: kind and key as get_source names them (`item` B1, `rule` or ' +
        '`part` for a screen part, `ac`, `question` Q3 / I-2 or the full <screenId>/Q3, `section` by code, `screen` by its id; without `screen`: ' +
        '`shared`, `overview`, `actor`, `flow`). Every stale rewritten link of each element moves to the piece\'s current text and the newest import; ' +
        'a link to a piece removed from the file is deleted (when the element has no rewritten link left, an `added` link with the note keeps it ' +
        "the reading layer's). `dropped`: piece keys whose dropped link is stale (the screen's pieces; without `screen`, the project's), handled " +
        'the same way. An element or dropped piece with nothing stale is refused (`<kind> <key> is not stale`), and so is the whole call. ' +
        `\`note\` (at least ${ACK_NOTE_MIN} characters): why the change does not affect the text. You may acknowledge without asking the person: ` +
        'each confirmed link is recorded as an ack with your note, waiting until a person reviews it (list_source_acks `waiting`, ' +
        'check_reading `acksWaitingReview`); tell the person which acks you made. When the text must change, rewrite the element with ' +
        'write_reading_screen instead. Returns `acknowledged` (element and piece, one per link) and `ackIds`. Needs the editor role.',
      inputSchema: z.strictObject({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        screen: screenParam.optional().describe("A screen id (list_screens[].screenCode, e.g. sc0101). Omit for the project's elements."),
        elements: z.array(elementKeySchema).max(200).optional(),
        dropped: z.array(z.string().min(1).max(300)).max(2000).optional(),
        note: z.string().max(1000).describe('Why the source change does not affect the reading text.'),
      }),
      outputSchema: z.object({ acknowledged: z.array(z.object({ kind: z.string(), key: z.string(), piece: z.string() })), ackIds: z.array(z.string()) }) satisfies z.ZodType<AckResult>,
    },
    async (input) =>
      guard('ack_source_change', { projectId: input.projectId, screen: input.screen }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const r = await inTx((tx) => ackSourceChange(tx, actor, { ...input, via: 'agent' }), 'ackSourceChange');
        if (!r.ok) return r.result;
        revalidatePath('/', 'layout');
        return done(r.data);
      }),
  );

  server.registerTool(
    'mark_source_acks_reviewed',
    {
      title: 'Mark acknowledged source changes as reviewed',
      description:
        'A person has read these acks (list_source_acks ids) and agrees the source changes did not need a rewrite: each is marked reviewed by ' +
        'the caller, now, and leaves the `acksWaitingReview` count. Call it only when the person asks you to, never on your own. An ack already ' +
        'reviewed keeps its reviewer; an id not of this project is refused. Returns `reviewed`: the ids marked by this call. Needs the editor role.',
      inputSchema: z.strictObject({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        ackIds: z.array(z.string().min(1).max(100)).min(1).max(500),
      }),
      outputSchema: z.object({ reviewed: z.array(z.string()) }),
    },
    async (input) =>
      guard('mark_source_acks_reviewed', { projectId: input.projectId }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const r = await inTx((tx) => markSourceAcksReviewed(tx, actor, input), 'markSourceAcksReviewed');
        if (!r.ok) return r.result;
        revalidatePath('/', 'layout');
        return done(r.data);
      }),
  );

  server.registerTool(
    'revert_to_verbatim',
    {
      title: 'Give elements of a screen back to the spec file',
      description:
        "Takes elements out of a screen's reading layer so the spec file speaks for them again (`screen`: its screen id). `elements`: kind and " +
        'key (`section` by code, `item`, `rule` / `part`, `ac`, `question` Q3 / I-2 or the full key, `screen` for its name and description). ' +
        'A section, item, part, AC or spec issue (I-n) is deleted; it is not rebuilt on the spot: its pieces are in `notShown` until the next ' +
        '`canonspec import`, which recreates it verbatim (`reimport` gives the command at the newest import\'s commit). A BrSE question (Qn) is ' +
        'never deleted, and neither is the screen: their links turn verbatim (a Qn\'s spec issue goes) and the next import writes the file\'s text. ' +
        'An element with no rewritten or added link is refused (`<kind> <key> is already verbatim`), and so is an approved screen; all or nothing. ' +
        'Recorded as one screen version (source `rewrite`, reason `revert to verbatim`). `deleted`: the elements as named; `check`: the reading ' +
        'checks after the revert (as check_reading). Needs the editor role.',
      inputSchema: z.strictObject({
        projectId: idSchema.describe('A project id from list_projects[].id.'),
        screen: screenParam.describe('A screen id (list_screens[].screenCode, e.g. sc0101).'),
        elements: z.array(elementKeySchema).min(1).max(200),
      }),
      outputSchema: z.object({
        deleted: z.array(z.object({ kind: z.string(), key: z.string() })),
        notShown: z.array(z.string()),
        reimport: z.string(),
        check: checkResult,
      }) satisfies z.ZodType<RevertResult>,
    },
    async (input) =>
      guard('revert_to_verbatim', { projectId: input.projectId, screen: input.screen }, async () => {
        const gate = await mcpAuthorize(actor, { projectId: input.projectId }, ['editor'], 'unknown project id');
        if (!gate.ok) return gate.result;
        const r = await inTx((tx) => revertToVerbatim(tx, actor, { ...input, via: 'agent' }), 'revertToVerbatim');
        if (!r.ok) return r.result;
        revalidatePath('/', 'layout');
        return done(r.data);
      }),
  );
}
