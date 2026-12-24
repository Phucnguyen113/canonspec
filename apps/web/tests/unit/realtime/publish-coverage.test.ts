// A screen write that forgets to publish a realtime event leaves every other open tab stale until
// someone reloads -- silently. This scan makes that omission loud: every exported function in a
// file that writes screen data must be declared either a WRITE (its body publishes) or NOT a
// screen write (a read, a write outside any screen, or a thin wrapper over a core that
// publishes), and a new function in those files fails here until someone decides which.
// Fails in BOTH directions, like usage/registry-drift.test.ts. No DB needed.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const LIB = path.resolve(__dirname, '../../../src/lib');

const FILES = [
  'spec-write/agent-approve-core.ts',
  'spec-write/comments-core.ts',
  'spec-write/flows-core.ts',
  'spec-write/link-rule-codes-core.ts',
  'spec-write/narrative-review-core.ts',
  'spec-write/overview-core.ts',
  'spec-write/projects-core.ts',
  'spec-write/review-core.ts',
  'spec-write/review-subject-core.ts',
  'spec-write/screen-spec-batch-core.ts',
  'spec-write/screens-core.ts',
  'spec-write/sections-core.ts',
  'spec-write/shared-spec-core.ts',
  'spec-write/spec-detail-core.ts',
  'spec-write/spec-items-core.ts',
  'ac/ac-write-core.ts',
  'excel/import.ts',
  'design-ingest/create.ts',
  'design-ingest/image.ts',
  'design-ingest/html/create.ts',
  'design-ingest/html/replace.ts',
  'design-ingest/persist.ts',
  'design-ingest/resync.ts',
  'design-ingest/drift.ts',
  'actions/comments.ts',
  'actions/review.ts',
  'actions/sections.ts',
  'actions/screens.ts',
  'actions/designs.ts',
  'actions/design-resync.ts',
  'actions/design-drift.ts',
  'actions/figma-import.ts',
  'actions/spec-detail.ts',
  'actions/spec-revisions.ts',
  'actions/spec-items.ts',
  'actions/shared-specs.ts',
  'actions/acceptance-criteria.ts',
  'actions/excel-import.ts',
];

/** Bodies must contain publishScreenEvent( or publishScreenChange(. */
const WRITES = new Set<string>([
  'createCommentCore',
  'resolveCommentCore',
  'runReviewTransitionInTx',
  'createScreenCore',
  'updateScreenCore',
  'createSectionInTx',
  'createSpecItemInTx',
  'applySpecDetailPatchInTx',
  'linkSpecToSharedCore',
  'unlinkSpecCore',
  'updateSharedSpecInTx',
  'deleteSpecItemCore',
  'reAnchorSpecItemCore',
  'unanchorSpecItemCore',
  'setSpecScopeCore',
  'confirmAnchorCore',
  'bulkConfirmAnchorsCore',
  'confirmAnchorsByAgentCore',
  'acknowledgeAgentAnchorsCore',
  'bulkSetSpecItemStatusCore',
  'createAcCore',
  'updateAcCore',
  'confirmAcCore',
  'deleteAcCore',
  'setFixtureCore',
  'moveAcCore',
  'importParsedItems',
  'createDesignFromFrame',
  'createDesignFromImage',
  'createDesignsFromHtml',
  'replaceDesignsFromHtml',
  'prepareScreenInTx', // screen.changed for a new screen; each creator publishes design.changed itself
  'resyncDesignFromFrame',
  'createScreen',
  'deleteDesign',
  'updateDesignLabel',
  'moveDesign',
  'createSharedSpecFromGroupCore',
  'linkManyToSharedCore',
]);

/** Reads, writes outside any screen, or wrappers whose core publishes. One-line reason each. */
const NOT_SCREEN_WRITES = new Set<string>([
  // --- comments / review / sections / screens
  'transitionReviewSubject', // delegates to runReviewTransitionInTx
  'transitionScreenStatusCore', // delegates to transitionReviewSubject
  'screenReviewSubject', // subject factory: runReviewTransitionInTx publishes for it (screenId set)
  'approveScreenByAgentCore', // delegates to transitionScreenStatusCore
  'createComment', // delegates to createCommentCore
  'resolveComment', // delegates to resolveCommentCore
  'transitionScreenStatus', // delegates to transitionScreenStatusCore
  'createSection', // delegates to createSectionCore
  'createSectionCore', // delegates to createSectionInTx
  'createSpecItemCore', // delegates to createSpecItemInTx
  'saveSpecDetailCore', // delegates to applySpecDetailPatchInTx
  'writeScreenSpecCore', // delegates to createSectionInTx, createSpecItemInTx and applySpecDetailPatchInTx
  'updateScreen', // delegates to updateScreenCore
  // --- flows, overview, projects: project-level narrative, no screen room to notify
  'createFlowCore', // flow, not a screen
  'createFlowInTx', // flow, not a screen
  'updateFlowCore', // flow, not a screen
  'deleteFlowCore', // flow, not a screen
  'moveFlowCore', // flow, not a screen
  'swapInList', // pure helper
  'addFlowStepCore', // flow step, not a screen
  'updateFlowStepCore', // flow step, not a screen
  'unlistedStepsMessage', // pure helper
  'setFlowStepsCore', // flow step, not a screen
  'setFlowStepsInTx', // flow step, not a screen
  'moveFlowStepCore', // flow step, not a screen
  'deleteFlowStepCore', // flow step, not a screen
  'toNarrativeEventDTO', // pure mapper
  'loadFlowReadiness', // read
  'loadOverviewReadiness', // read
  'transitionFlowStatusCore', // flow review, not a screen (no screenId on that subject)
  'flowReviewSubject', // subject factory, flow review, not a screen
  'overviewReviewSubject', // subject factory, overview review, not a screen
  'transitionOverviewStatusCore', // overview review, not a screen (no screenId on that subject)
  'ensureOverviewCore', // project overview, not a screen
  'updateOverviewCore', // project overview, not a screen
  'createActorCore', // project overview actor, not a screen
  'updateActorCore', // project overview actor, not a screen
  'moveActorCore', // project overview actor, not a screen
  'deleteActorCore', // project overview actor, not a screen
  'createProjectCore', // creates a project; nobody is in a room for it yet
  // --- spec content
  'linkPlainRuleCodesCore', // delegates to saveSpecDetailCore
  'scanPlainRuleCodes', // read
  'createSharedSpecCore', // a new SharedSpec has no consumers yet; project-level record
  'deleteSharedSpecCore', // refuses while consumers exist, so no screen changes
  'listSharedSpecsCore', // read
  'listSharedSpecsWithUsageCore', // read
  'getSharedSpecConsumersCore', // read
  'unlinkAllConsumersCore', // delegates to unlinkSpecCore
  'toDTO', // pure mapper
  'applyAnchorInTx', // runs inside a caller's transaction; the caller publishes
  // --- design
  'previewResync', // caches a Figma drift summary on the snapshot; no screen content changes
  'resyncDesign', // delegates to resyncDesignFromFrame
  'checkDesignDrift', // delegates to previewResync (drift cache only)
  'importFigmaFrame', // delegates to createDesignFromFrame
  'nextDesignOrder', // read inside the creator's transaction
  'insertDesignWithPool', // runs inside a creator's transaction; the creator publishes
  'resolveTarget', // read (pre-check before any file is written)
  'writeFilesThenTransact', // file/transaction plumbing; the work it runs publishes
  'assertHtmlWidth', // input check
  'renderHtmlForScreen', // scan + render; writes nothing
  'previewCreateFromHtml', // dry run; writes nothing
  'advisoryLockKeys', // pure helper
  'wholePageLabel', // pure helper (label of a whole-page html design)
  // --- action wrappers over cores
  'saveSpecDetail', // delegates to saveSpecDetailCore
  'linkPlainRuleCodes', // delegates to linkPlainRuleCodesCore
  'listSpecRevisions', // read
  'restoreSpecRevision', // delegates to saveSpecDetail (saveSpecDetailCore)
  'createSpecItem', // delegates to createSpecItemCore
  'deleteSpecItem', // delegates to deleteSpecItemCore
  'confirmAnchor', // delegates to confirmAnchorCore
  'bulkConfirmAnchors', // delegates to bulkConfirmAnchorsCore
  'acknowledgeAgentAnchors', // delegates to acknowledgeAgentAnchorsCore
  'bulkSetSpecItemStatus', // delegates to bulkSetSpecItemStatusCore
  'reAnchorSpecItem', // delegates to reAnchorSpecItemCore
  'unanchorSpecItem', // delegates to unanchorSpecItemCore
  'setSpecScope', // delegates to setSpecScopeCore
  'createSharedSpec', // delegates to createSharedSpecCore
  'updateSharedSpec', // delegates to updateSharedSpecCore
  'updateSharedSpecCore', // delegates to updateSharedSpecInTx
  'nextSharedSpecCode', // reads the codes only
  'toPng', // pure image conversion, no DB write
  'linkSpecToShared', // delegates to linkSpecToSharedCore
  'unlinkSpec', // delegates to unlinkSpecCore
  'deleteSharedSpec', // delegates to deleteSharedSpecCore
  'listSharedSpecs', // read
  'getSharedSpecConsumers', // read
  'unlinkAllConsumers', // delegates to unlinkAllConsumersCore
  'findSharedSpecDuplicates', // read
  'createSharedSpecFromGroup', // delegates to createSharedSpecFromGroupCore
  'linkManyToShared', // delegates to linkManyToSharedCore
  'listAcceptanceCriteria', // read
  'createAcceptanceCriterion', // delegates to createAcCore
  'updateAcceptanceCriterion', // delegates to updateAcCore
  'confirmAcceptanceCriteria', // delegates to confirmAcCore
  'deleteAcceptanceCriterion', // delegates to deleteAcCore
  'moveAcceptanceCriterion', // delegates to moveAcCore
  'saveScreenFixture', // delegates to setFixtureCore
  'importExcelMatrix', // delegates to importParsedItems
]);

const DECLARATION = /^export (?:async )?function (\w+)|^export const (\w+) = withUsage\(/gm;
// publishAc is ac-write-core's private wrapper over publishScreenChange; bulkLinkNodesCore is
// shared-spec-core's private engine behind the two bulk-link cores. Both are checked below.
const PUBLISHES = /\b(?:publishScreenEvent|publishScreenChange|publishAc|bulkLinkNodesCore)\(/;

function declarations(source: string): { name: string; body: string }[] {
  const starts = [...source.matchAll(DECLARATION)].map((m) => ({ name: (m[1] ?? m[2])!, index: m.index! }));
  // A body ends at the next top-level declaration, exported or not, so a private helper's own
  // publish call is not credited to the export above it.
  const exportStarts = [...source.matchAll(/^(?:export |async function |function |const |type |interface |class )/gm)].map((m) => m.index!);
  return starts.map(({ name, index }) => {
    const end = exportStarts.find((i) => i > index) ?? source.length;
    return { name, body: source.slice(index, end) };
  });
}

const found = FILES.flatMap((file) => declarations(readFileSync(path.join(LIB, file), 'utf8')).map((d) => ({ ...d, file })));

describe('every screen write path publishes a realtime event', () => {
  it('scans a non-trivial number of functions (a broken regex must not pass vacuously)', () => {
    expect(found.length).toBeGreaterThan(80);
  });

  it('every spec-write *-core.ts file is scanned (a new core cannot escape the guard)', () => {
    const cores = readdirSync(path.join(LIB, 'spec-write'))
      .filter((f) => f.endsWith('-core.ts'))
      .map((f) => `spec-write/${f}`);
    expect(cores.filter((f) => !FILES.includes(f))).toEqual([]);
  });

  it('every "delegates to X" classification really calls X(', () => {
    const source = readFileSync(__filename, 'utf8');
    const claims = [...source.matchAll(/^  '(\w+)', \/\/ delegates to (\w+)/gm)].map((m) => ({ name: m[1]!, target: m[2]! }));
    expect(claims.length).toBeGreaterThan(20);
    const bodies = new Map(found.map((d) => [d.name, d.body]));
    const lies = claims.filter((c) => !new RegExp(`\\b${c.target}\\(`).test(bodies.get(c.name) ?? '')).map((c) => `${c.name} -> ${c.target}`);
    expect(lies).toEqual([]);
  });

  it('every exported function is classified exactly once', () => {
    const unclassified = found.filter((d) => !WRITES.has(d.name) && !NOT_SCREEN_WRITES.has(d.name)).map((d) => `${d.file}: ${d.name}`);
    expect(unclassified, 'classify these in WRITES or NOT_SCREEN_WRITES').toEqual([]);
    expect([...WRITES].filter((n) => NOT_SCREEN_WRITES.has(n))).toEqual([]);
  });

  it('no classification names a function that no longer exists', () => {
    const names = new Set(found.map((d) => d.name));
    expect([...WRITES, ...NOT_SCREEN_WRITES].filter((n) => !names.has(n))).toEqual([]);
  });

  it('every WRITE publishes, and every NOT_SCREEN_WRITE does not (a stale classification hides a gap)', () => {
    const missing = found.filter((d) => WRITES.has(d.name) && !PUBLISHES.test(d.body)).map((d) => `${d.file}: ${d.name}`);
    expect(missing, 'these writes never call publishScreenEvent/publishScreenChange').toEqual([]);
    const stale = found.filter((d) => NOT_SCREEN_WRITES.has(d.name) && PUBLISHES.test(d.body)).map((d) => `${d.file}: ${d.name}`);
    expect(stale, 'these publish, so they belong in WRITES').toEqual([]);
  });

  it('the private helpers some cores publish through really publish', () => {
    const helper = (file: string, header: string): string => {
      const source = readFileSync(path.join(LIB, file), 'utf8');
      const start = source.indexOf(header);
      expect(start, `${header} not found in ${file}`).toBeGreaterThanOrEqual(0);
      const rest = source.slice(start + header.length);
      return rest.slice(0, rest.search(/^(?:export |async function |function |const |type |interface |class )/m));
    };
    expect(helper('ac/ac-write-core.ts', 'async function publishAc(')).toMatch(/publishScreenChange\(/);
    expect(helper('spec-write/shared-spec-core.ts', 'async function bulkLinkNodesCore(')).toMatch(/publishScreenChange\(/);
  });
});
