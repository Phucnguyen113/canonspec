// Bulk create/update spec items from a parsed Excel sheet (Excel import v2). Plain module
// (no 'use server' directive), same rationale as build-bundle.ts -- called from a Server
// Action in lib/actions/excel-import.ts, kept separate so this stays independently
// testable/reusable. Decision logic (idempotency, anchor assignment) lives in
// packages/shared/import-plan.ts; this file only resolves that plan into DB writes.
import { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';
import { resolveOpenChangeRequestId } from '@/lib/change-request/members';
import { assertScreenEditable } from '@/lib/screen-editable';
import { publishScreenEvent } from '@/lib/realtime/publish';
import { withScreenVersions } from '@/lib/screen-versions/record';
import { planImport, type ExistingNodeRef } from '@canonspec/shared';
import { DEFAULT_IMPORT_LANGUAGE_MAP, mergeLoc, type ImportLanguageMap, type LocMap, BBoxPercent, ItemType, Loc, MatchCandidate, ParseResult, SpecRevisionSnapshot } from '@canonspec/shared';

export interface ImportReport {
  createdCount: number;
  updatedCount: number;
  autoMatchedCount: number;
  warnings: string[];
  // 2026-08-29-shared-spec-reuse, phase 3: nodes whose `logic` was intentionally left
  // untouched by this re-import because they're linked to a SharedSpec -- the other 5 spec
  // fields (required/min/max/default/formatPlaceholder) still updated normally.
  skippedSharedLogic: { nodeId: string; itemName: string; sharedSpecCode: string }[];
}

/**
 * `designId` null means the screen has no design yet -- every item imports Unanchored
 * (anchorStatus 'none', no bbox/designId/figmaNodeId), matching nothing. Idempotent: a
 * second run against the same screen+parseResult never duplicates nodes -- see
 * import-plan.ts's normalize(itemName.en) key. Re-import only ever touches Spec fields on
 * an existing node; the node itself (anchor, curation) is left untouched.
 */
export async function importParsedItems(
  screenId: string,
  designId: string | null,
  parseResult: ParseResult,
  actorId: string,
  languages: ImportLanguageMap = DEFAULT_IMPORT_LANGUAGE_MAP,
  options: { versionReason?: string | null } = {},
): Promise<ImportReport> {
  const screen = await prisma.screen.findUniqueOrThrow({ where: { id: screenId } });

  if (designId) {
    const design = await prisma.design.findUnique({ where: { id: designId } });
    if (!design || design.screenId !== screen.id) {
      throw new Error('That design does not belong to this screen.');
    }
  }

  const existingNodeRows = await prisma.node.findMany({
    where: { screenId: screen.id },
    select: { id: true, itemName: true, figmaNodeId: true, designId: true },
  });
  // A node's figmaNodeId only collides with a candidate from the SAME design (Node's
  // @@unique is scoped [designId, figmaNodeId]) -- a node anchored on a different design
  // doesn't claim anything in THIS design's pool, so its figmaNodeId is reported as null
  // (not anchored, as far as this import is concerned) rather than incorrectly excluding an
  // unrelated candidate that happens to share a raw Figma node id across designs.
  const existingNodes: ExistingNodeRef[] = existingNodeRows.map((n) => ({
    id: n.id,
    // Matched on the language THIS file declares for its Name column, not on a fixed one.
    matchName: (n.itemName as unknown as LocMap)[languages.nameLine1] ?? '',
    figmaNodeId: designId && n.designId === designId ? n.figmaNodeId : null,
  }));

  let candidates: MatchCandidate[] = [];
  if (designId) {
    const snapshot = await prisma.figmaSnapshot.findUnique({ where: { designId }, include: { candidates: true } });
    candidates = (snapshot?.candidates ?? [])
      .filter((c) => !c.collapsed)
      .map((c) => ({
        figmaNodeId: c.figmaNodeId,
        figmaName: c.figmaName,
        itemType: c.itemType as ItemType,
        textContent: c.textContent,
        bbox: c.bbox as unknown as BBoxPercent,
        figmaComponentId: c.figmaComponentId,
        badge: c.badge,
        zOrder: c.zOrder,
      }));
  }

  const plan = planImport({ parseResult, existingNodes, candidates, designId, languages });
  const report: ImportReport = { createdCount: 0, updatedCount: 0, autoMatchedCount: 0, warnings: plan.warnings, skippedSharedLogic: [] };

  await prisma.$transaction(
    async (tx) => {
      await assertScreenEditable(tx, screen.id);
      await withScreenVersions(tx, [screen.id], { actorId, source: 'excel', reason: options.versionReason ?? null }, async () => {
        // Lock-consistent read for the toUpdateSpec loop's revision snapshot below, taken AFTER
        // the row lock above -- the pre-transaction existingNodeRows read (used only for
        // planImport's matching) can go stale under a concurrent editor save that lands on the
        // same node while this transaction was queued behind the lock, which would otherwise
        // bake a Node state that never really existed into a permanent SpecRevision row.
        const updateNodeIds = plan.toUpdateSpec.map((u) => u.nodeId);
        const lockedNodeRows =
          updateNodeIds.length > 0
            ? await tx.node.findMany({
                where: { id: { in: updateNodeIds } },
                select: { id: true, itemName: true, itemType: true, sectionId: true, status: true, specScope: true },
              })
            : [];
        const lockedNodeById = new Map(lockedNodeRows.map((n) => [n.id, n]));

        // Same lock-consistent posture as lockedNodeRows above, but for the SharedSpec guard
        // (2026-08-29-shared-spec-reuse, phase 3): a node whose Spec is linked must keep its
        // `logic` untouched by this re-import. A node with no Spec row yet is absent here, which
        // correctly reads as "not linked" below.
        const lockedSpecRows = updateNodeIds.length > 0 ? await tx.spec.findMany({ where: { nodeId: { in: updateNodeIds } } }) : [];
        const lockedSpecByNodeId = new Map(lockedSpecRows.map((s) => [s.nodeId, s]));
        const linkedSharedSpecIds = [...new Set(lockedSpecRows.map((s) => s.sharedSpecId).filter((id): id is string => id != null))];
        const sharedSpecRows = linkedSharedSpecIds.length > 0 ? await tx.sharedSpec.findMany({ where: { id: { in: linkedSharedSpecIds } } }) : [];
        const sharedSpecCodeById = new Map(sharedSpecRows.map((s) => [s.id, s.code]));

        const existingSections = await tx.section.findMany({ where: { screenId: screen.id } });
        const sectionIdByCode = new Map(existingSections.map((s) => [s.code, s.id]));
        let nextSectionOrder = existingSections.reduce((max, s) => Math.max(max, s.order + 1), 0);
        for (const section of parseResult.sections) {
          if (sectionIdByCode.has(section.code)) continue;
          const created = await tx.section.create({
            data: { screenId: screen.id, code: section.code, name: section.name as unknown as Prisma.InputJsonValue, order: nextSectionOrder++ },
          });
          sectionIdByCode.set(section.code, created.id);
        }

        const maxBadge = await tx.node.aggregate({ where: { screenId: screen.id }, _max: { badgeNumber: true } });
        let nextBadge = (maxBadge._max.badgeNumber ?? 0) + 1;

        // Collected across both loops below, written with one createMany after -- an
        // Excel-driven revision per item via individual creates would double this transaction's
        // round-trips on top of the per-item node+spec writes already inside it.
        const revisionRecords: { nodeId: string; actorId: string; data: Prisma.InputJsonValue }[] = [];

        for (const item of plan.toCreate) {
          const node = await tx.node.create({
            data: {
              screenId: screen.id,
              sectionId: item.sectionCode ? sectionIdByCode.get(item.sectionCode) ?? null : null,
              itemName: item.itemName as unknown as Prisma.InputJsonValue,
              itemType: item.itemType,
              badgeNumber: nextBadge++,
              zOrder: item.anchor?.zOrder ?? 0,
              include: true,
              // Never 'confirmed' here -- an auto-match is unconfirmed by construction (Phase
              // 6's board confirm/re-anchor flow is the only path to 'confirmed' for an
              // Excel-imported item). No anchor at all -> 'none', not 'suggested'.
              anchorStatus: item.anchor ? 'suggested' : 'none',
              ...(item.anchor
                ? {
                    designId: item.anchor.designId,
                    bbox: item.anchor.bbox as unknown as Prisma.InputJsonValue,
                    figmaNodeId: item.anchor.figmaNodeId,
                    figmaName: item.anchor.figmaName,
                    textContent: item.anchor.textContent,
                    figmaComponentId: item.anchor.figmaComponentId,
                  }
                : {}),
            },
          });
          await tx.spec.create({
            data: {
              nodeId: node.id,
              required: item.spec.required,
              min: item.spec.min,
              max: item.spec.max,
              default: item.spec.default,
              formatPlaceholder: item.spec.formatPlaceholder,
              logic: item.spec.logic as unknown as Prisma.InputJsonValue,
            },
          });
          report.createdCount++;
          if (item.anchor) report.autoMatchedCount++;

          const baseline: SpecRevisionSnapshot = {
            itemName: item.itemName,
            itemType: item.itemType,
            sectionId: item.sectionCode ? sectionIdByCode.get(item.sectionCode) ?? null : null,
            status: 'draft',
            // Import only ever creates design items; business-logic scope is set afterwards
            // from the board. Recorded explicitly so this snapshot diffs cleanly against a
            // later one written after a conversion.
            specScope: 'node',
            spec: item.spec,
          };
          revisionRecords.push({ nodeId: node.id, actorId, data: baseline as unknown as Prisma.InputJsonValue });
        }

        for (const update of plan.toUpdateSpec) {
          // shared-spec-reuse guard (phase 3): a re-import is a bulk, usually-unrelated
          // operation -- forcing an unlink/overwrite decision per row would be heavy-handed, and
          // silently overwriting shared content would be worse. Skip `logic` alone; every other
          // field updates exactly as before.
          const existingSpec = lockedSpecByNodeId.get(update.nodeId);
          const sharedSpecId = existingSpec?.sharedSpecId ?? null;

          const baseSpecData = {
            required: update.spec.required,
            min: update.spec.min,
            max: update.spec.max,
            default: update.spec.default,
            formatPlaceholder: update.spec.formatPlaceholder,
          };
          // Merged into whatever the row already holds, not written over it. The file carries two
          // logic columns; that is not a claim that every other language is empty. Replacing was
          // already blanking English on every re-import, and would erase any language the template
          // has no column for.
          const mergedLogic = mergeLoc(existingSpec?.logic as unknown as LocMap | undefined, update.spec.logic) as unknown as Prisma.InputJsonValue;
          await tx.spec.upsert({
            where: { nodeId: update.nodeId },
            // `create` only ever fires when no Spec row exists yet, which means `sharedSpecId`
            // is necessarily null (nothing to link to) -- always safe to write the Excel logic.
            create: { nodeId: update.nodeId, ...baseSpecData, logic: mergedLogic },
            update: sharedSpecId ? baseSpecData : { ...baseSpecData, logic: mergedLogic },
          });
          await tx.node.update({ where: { id: update.nodeId }, data: { contentVersion: { increment: 1 } } });
          report.updatedCount++;

          if (sharedSpecId) {
            report.skippedSharedLogic.push({
              nodeId: update.nodeId,
              itemName: (lockedNodeById.get(update.nodeId)?.itemName as unknown as LocMap | undefined)?.[languages.nameLine1] ?? '',
              sharedSpecCode: sharedSpecCodeById.get(sharedSpecId) ?? sharedSpecId,
            });
          }

          // Node itself is untouched by re-import (see this function's doc comment) -- the
          // snapshot's itemName/itemType/sectionId/status come from the lock-consistent read
          // above, matching what the row still holds once this update lands.
          const existing = lockedNodeById.get(update.nodeId);
          if (existing) {
            // Snapshot the ACTUAL DB logic, not the Excel sheet's -- when linked, that's
            // `existingSpec.logic` (unchanged by this write); a snapshot of `update.spec.logic`
            // here would record a `Spec.logic` value that was never actually written, and a
            // later restore from it would silently reintroduce content that never existed.
            const actualLogic = sharedSpecId ? (existingSpec!.logic as unknown as LocMap) : mergeLoc(existingSpec?.logic as unknown as LocMap | undefined, update.spec.logic);
            const snapshot: SpecRevisionSnapshot = {
              itemName: existing.itemName as unknown as Loc,
              itemType: existing.itemType,
              sectionId: existing.sectionId,
              status: existing.status,
              specScope: existing.specScope,
              spec: { ...update.spec, logic: actualLogic },
            };
            revisionRecords.push({ nodeId: update.nodeId, actorId, data: snapshot as unknown as Prisma.InputJsonValue });
          }
        }

        if (revisionRecords.length > 0) {
          const changeRequestId = await resolveOpenChangeRequestId(tx, { kind: 'screen', targetId: screen.id });
          await tx.specRevision.createMany({ data: revisionRecords.map((r) => ({ ...r, changeRequestId })) });
        }

        // An import touches an unbounded set of nodes and sections: always the collapsed kind.
        await publishScreenEvent(tx, { projectId: screen.projectId, screenId: screen.id, kind: 'nodes.bulk', actor: { userId: actorId, via: 'ui' } });
      });
    },
    // Real sheets run ~50-100 items (see plan risk notes) -- well past Prisma's 5s default
    // interactive-transaction timeout once section/badge lookups and per-item create+spec
    // round-trips are counted.
    { timeout: 20_000 },
  );

  return report;
}
