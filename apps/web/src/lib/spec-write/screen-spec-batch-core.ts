// One screen's sections, new items (with section and spec) and item edits, written in ONE
// transaction behind ONE fingerprint check (2026-11-19-mcp-batch-write). Exists because an agent
// writing a screen through the single tools pays a round trip per create_section /
// create_spec_item / update_spec_item; this runs the same in-transaction bodies those cores run,
// so every write rule (lock, fingerprint, include guard, shared-spec guard, revisions, events)
// is the one they already enforce. Any failing entry rolls the whole batch back, and its error
// names the entry (`create[3]: ...`) so the caller can fix it and resend.
import 'server-only';
import { prisma, type PrismaTx } from '@/lib/prisma';
import type { SessionUser } from '@/lib/auth-guard';
import { assertScreenEditable, ScreenLockedError } from '@/lib/screen-editable';
import { StaleFingerprintError } from '@/lib/mcp/write-guards';
import { NODE_STATUSES, type NodeStatus } from '@/lib/node-dto';
import {
  ITEM_TYPES,
  SPEC_SCOPES,
  itemCodeLabel,
  locHasText,
  mergeLoc,
  specLanguageLabel,
  type ItemType,
  type LocMap,
  type PlainRuleCodeHit,
  type SpecScope,
} from '@canonspec/shared';
import { primaryLanguageFor } from '@/lib/spec-write/project-language';
import type { ActionResult } from './action-result';
import { BusinessError, NOT_FOUND_ERROR, classifySpecWriteError, isTxTimeout } from './errors';
import { runFingerprintGatedMutation } from './fingerprint-gate';
import { createSectionInTx } from './sections-core';
import { createSpecItemInTx } from './spec-items-core';
import { applySpecDetailPatchInTx, scanPlainRuleCodes, type SaveSpecDetailPatch } from './spec-detail-core';
import { versionContextOf, withScreenVersions } from '@/lib/screen-versions/record';

export const BATCH_MAX_SECTIONS = 20;
/** `create` + `update` together. */
export const BATCH_MAX_ITEMS = 100;

// A full batch is a few thousand small queries; Prisma's 5 s default is sized for one item.
// A large batch holds the screen lock for seconds, so a concurrent UI save on that screen may get "write conflict -- retry".
const BATCH_TX_TIMEOUT_MS = 20_000;

/** A section of this screen, by id, or by code -- a code in this call's `sections` first, then
 * an existing section's. (An existing code can't be in `sections` at all: that is refused.) */
export type BatchSectionRef = { id: string } | { code: string };

export interface ScreenSpecBatch {
  sections?: { code: string; name: LocMap }[];
  create?: {
    itemName: LocMap;
    itemType: ItemType;
    specScope?: SpecScope;
    section?: BatchSectionRef;
    spec?: { required: boolean; logic: LocMap; min?: string | null; max?: string | null; default?: string | null; formatPlaceholder?: string | null };
  }[];
  update?: {
    nodeId: string;
    itemName?: LocMap;
    itemType?: ItemType;
    status?: NodeStatus;
    /** `null` clears the item's section. */
    section?: BatchSectionRef | null;
    spec?: SaveSpecDetailPatch['spec'];
  }[];
}

export interface ScreenSpecBatchResult {
  newFingerprint?: string;
  /** All three lists are in input order. */
  sections: { code: string; sectionId: string }[];
  /** `ruleCode` (e.g. "BR-3") only for a `specScope: 'screen'` item. */
  created: { nodeId: string; ruleCode?: string }[];
  updated: { nodeId: string }[];
  /** Hand-typed `BR-n` codes, per entry that wrote logic and has any (`entry` = 'create[0]'). */
  plainRuleCodes: { entry: string; hits: PlainRuleCodeHit[] }[];
}

const LOG_CONTEXT = 'writeScreenSpecCore';

/** Re-throws an entry's error with the entry's position in front. Screen-level refusals (stale
 * fingerprint, approved screen) and a transaction timeout are about the whole call, not the
 * entry, so they pass through as they are. */
function withEntryLabel(label: string, err: unknown): unknown {
  if (err instanceof StaleFingerprintError || err instanceof ScreenLockedError) return err;
  if (isTxTimeout(err)) return err;
  return new BusinessError(`${label}: ${classifySpecWriteError(err, LOG_CONTEXT)}`);
}

async function entry<T>(label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw withEntryLabel(label, err);
  }
}

function isEmptyUpdate(e: NonNullable<ScreenSpecBatch['update']>[number]): boolean {
  return (
    e.itemName === undefined &&
    e.itemType === undefined &&
    e.status === undefined &&
    e.section === undefined &&
    (e.spec === undefined || Object.keys(e.spec).length === 0)
  );
}

/** The same input checks the single cores run before their transactions, per entry. Returns the
 * first error (entry-prefixed), or the trimmed section codes. */
async function validateBatch(screenId: string, batch: Required<ScreenSpecBatch>): Promise<{ error: string } | { codes: string[] }> {
  const { sections, create, update } = batch;
  if (sections.length + create.length + update.length === 0) {
    return { error: 'nothing to write -- give at least one entry in sections, create or update' };
  }
  if (sections.length > BATCH_MAX_SECTIONS) {
    return { error: `too many sections: ${sections.length} (at most ${BATCH_MAX_SECTIONS} per call)` };
  }
  if (create.length + update.length > BATCH_MAX_ITEMS) {
    return { error: `too many items: ${create.length + update.length} in create + update (at most ${BATCH_MAX_ITEMS} per call)` };
  }

  const primaryLanguage = await primaryLanguageFor(prisma, { screenId });
  const nameError = `Name is required in ${specLanguageLabel(primaryLanguage)}`;

  const codes: string[] = [];
  for (const [i, s] of sections.entries()) {
    const code = s.code.trim();
    if (!code) return { error: `sections[${i}]: Section code is required` };
    if (!locHasText(s.name, primaryLanguage)) return { error: `sections[${i}]: ${nameError}` };
    const first = codes.indexOf(code);
    if (first !== -1) return { error: `sections[${i}]: code "${code}" is already used by sections[${first}] in this call` };
    codes.push(code);
  }

  for (const [i, c] of create.entries()) {
    if (!locHasText(c.itemName, primaryLanguage)) return { error: `create[${i}]: ${nameError}` };
    if (!ITEM_TYPES.includes(c.itemType)) return { error: `create[${i}]: Invalid item type: "${c.itemType}"` };
    const specScope = c.specScope ?? 'node';
    if (!SPEC_SCOPES.includes(specScope)) return { error: `create[${i}]: Invalid spec scope: "${specScope}"` };
  }

  // A name patch is checked against the merged result, as saveSpecDetailCore does. Nodes not on
  // this screen are skipped here and refused inside the transaction.
  const renamed = update.filter((u) => u.itemName).map((u) => u.nodeId);
  const currentNames = renamed.length
    ? new Map(
        (await prisma.node.findMany({ where: { id: { in: renamed }, screenId }, select: { id: true, itemName: true } })).map((n) => [
          n.id,
          n.itemName as unknown as LocMap,
        ]),
      )
    : new Map<string, LocMap>();
  const seen = new Map<string, number>();
  for (const [i, u] of update.entries()) {
    const first = seen.get(u.nodeId);
    if (first !== undefined) return { error: `update[${i}]: same nodeId as update[${first}] -- put both edits in one entry` };
    seen.set(u.nodeId, i);
    if (isEmptyUpdate(u)) return { error: `update[${i}]: patch contains no fields to update` };
    if (u.itemName) {
      const current = currentNames.get(u.nodeId);
      if (current && !locHasText(mergeLoc(current, u.itemName), primaryLanguage)) return { error: `update[${i}]: ${nameError}` };
    }
    if (u.itemType !== undefined && !ITEM_TYPES.includes(u.itemType)) return { error: `update[${i}]: Invalid item type: "${u.itemType}"` };
    if (u.status !== undefined && !NODE_STATUSES.includes(u.status)) return { error: `update[${i}]: Invalid status: "${u.status}"` };
  }

  return { codes };
}

export async function writeScreenSpecCore(
  actor: SessionUser,
  screenId: string,
  input: ScreenSpecBatch,
  options: { expectedFingerprint?: string; requireIncluded?: boolean; via: 'ui' | 'agent'; versionReason?: string | null },
): Promise<ActionResult<ScreenSpecBatchResult>> {
  try {
    const { projectId } = await prisma.screen.findUniqueOrThrow({ where: { id: screenId }, select: { projectId: true } });
    const batch = { sections: input.sections ?? [], create: input.create ?? [], update: input.update ?? [] };
    const checked = await validateBatch(screenId, batch);
    if ('error' in checked) return { success: false, error: checked.error };

    const via = options.via;
    // An agent may write a business-logic item but never publish one (assertMayPublishScope); a
    // UI caller keeps the UI's rules.
    const patchOptions = { requireIncluded: options.requireIncluded, machineWrite: via === 'agent', via };

    const { data, newFingerprint } = await prisma.$transaction(
      async (tx) => {
        await assertScreenEditable(tx, screenId);

        // One version for the whole call, outside the gate so its fingerprint stays as it is.
        return withScreenVersions(tx, [screenId], versionContextOf(actor.id, options), () =>
          runFingerprintGatedMutation(tx, screenId, options.expectedFingerprint, async () => {
            const sections: ScreenSpecBatchResult['sections'] = [];
            const createdCodes = new Map<string, string>();
            for (const [i, s] of batch.sections.entries()) {
              const code = checked.codes[i];
              const section = await entry(`sections[${i}]`, () => createSectionInTx(tx, actor, screenId, { code, name: s.name }, via));
              createdCodes.set(code, section.id);
              sections.push({ code, sectionId: section.id });
            }

            const resolveSection = (ref: BatchSectionRef) => resolveSectionRef(tx, screenId, createdCodes, ref);

            const created: ScreenSpecBatchResult['created'] = [];
            for (const [i, c] of batch.create.entries()) {
              created.push(
                await entry(`create[${i}]`, async () => {
                  const sectionId = c.section ? await resolveSection(c.section) : undefined;
                  const node = await createSpecItemInTx(
                    tx,
                    actor,
                    screenId,
                    {
                      itemName: c.itemName,
                      itemType: c.itemType,
                      specScope: c.specScope ?? 'node',
                      figmaNodeId: null,
                      figmaName: null,
                      textContent: null,
                      figmaComponentId: null,
                      zOrder: 0,
                    },
                    via,
                  );
                  if (sectionId !== undefined || c.spec) {
                    await applySpecDetailPatchInTx(tx, actor, node.id, { sectionId, spec: c.spec }, patchOptions);
                  }
                  return {
                    nodeId: node.id,
                    ...(node.specScope === 'screen'
                      ? { ruleCode: itemCodeLabel({ specScope: 'screen', badge: node.badgeNumber, ruleNumber: node.ruleNumber }) }
                      : {}),
                  };
                }),
              );
            }

            const updated: ScreenSpecBatchResult['updated'] = [];
            for (const [i, u] of batch.update.entries()) {
              updated.push(
                await entry(`update[${i}]`, async () => {
                  // applySpecDetailPatchInTx takes any node; the lock and fingerprint held here are
                  // this screen's, so a node of another screen must not get through. A node of another
                  // project reads as unknown: the caller was authorized for this project only, so
                  // naming it "another screen" would confirm the id exists.
                  const node = await tx.node.findUnique({ where: { id: u.nodeId }, select: { screenId: true, screen: { select: { projectId: true } } } });
                  if (!node || node.screen.projectId !== projectId) throw new BusinessError(NOT_FOUND_ERROR);
                  if (node.screenId !== screenId) {
                    throw new BusinessError('that item belongs to another screen -- one call writes one screen');
                  }
                  const sectionId = u.section === undefined ? undefined : u.section === null ? null : await resolveSection(u.section);
                  await applySpecDetailPatchInTx(
                    tx,
                    actor,
                    u.nodeId,
                    { itemName: u.itemName, itemType: u.itemType, status: u.status, sectionId, spec: u.spec },
                    patchOptions,
                  );
                  return { nodeId: u.nodeId };
                }),
              );
            }

            return { sections, created, updated };
          }),
        );
      },
      { timeout: BATCH_TX_TIMEOUT_MS },
    );

    // Advisory and read-only, after commit (as saveSpecDetailCore): a failing scan never turns the
    // committed write into an error.
    const logicWrites = [
      ...data.created.flatMap((c, i) => (batch.create[i].spec ? [{ entry: `create[${i}]`, nodeId: c.nodeId }] : [])),
      ...data.updated.flatMap((u, i) => (batch.update[i].spec?.logic !== undefined ? [{ entry: `update[${i}]`, nodeId: u.nodeId }] : [])),
    ];
    const plainRuleCodes: ScreenSpecBatchResult['plainRuleCodes'] = [];
    for (const write of logicWrites) {
      try {
        const hits = await scanPlainRuleCodes(write.nodeId);
        if (hits.length) plainRuleCodes.push({ entry: write.entry, hits });
      } catch (scanErr) {
        console.error(`[spec-write:${LOG_CONTEXT}] plain rule code scan failed`, scanErr);
      }
    }

    return { success: true, data: { ...data, newFingerprint, plainRuleCodes } };
  } catch (err) {
    return { success: false, error: classifySpecWriteError(err, LOG_CONTEXT) };
  }
}

async function resolveSectionRef(tx: PrismaTx, screenId: string, createdCodes: Map<string, string>, ref: BatchSectionRef): Promise<string> {
  // An id is checked against the screen by applySpecDetailPatchInTx.
  if ('id' in ref) return ref.id;
  const code = ref.code.trim();
  const created = createdCodes.get(code);
  if (created) return created;
  const existing = await tx.section.findFirst({ where: { screenId, code }, select: { id: true } });
  if (!existing) throw new BusinessError(`no section with code "${code}" on this screen or in sections`);
  return existing.id;
}
