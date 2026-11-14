// Single adapter from a Prisma node row (however each caller happens to have selected it) to the
// two input shapes packages/shared/export-inclusion.ts's pure functions consume.
//
// Pulled out after this exact mapping was hand-copied in three places -- build-bundle.ts,
// build-project-zip.ts's preflight, and export-coverage.ts -- which is precisely the drift this
// task exists to remove, one layer down: the RULE was de-duplicated into export-inclusion.ts, but
// the Prisma-row-to-input mapping around it kept getting re-typed at each call site.
//
// Deliberately pure and DB-free -- no 'server-only', no prisma import -- so build-bundle.ts,
// which is not export-only (the in-app viewer uses it too), can depend on this module without
// pulling anything export-route-specific along with it.
import { isWrittenIn, type ExportCoverageInput, type ExportInclusionInput, type LocMap } from '@screen-spec/shared';

interface InclusionNodeShape {
  include: boolean;
  specScope: string;
  anchorStatus: string;
  status: string;
  bbox: unknown;
  designId: string | null;
  spec: unknown;
}

export function toExportInclusionInput(node: InclusionNodeShape): ExportInclusionInput {
  return {
    include: node.include,
    specScope: node.specScope,
    anchorStatus: node.anchorStatus,
    status: node.status,
    hasBbox: node.bbox != null,
    hasDesign: node.designId != null,
    hasSpec: node.spec != null,
  };
}

export function toExportCoverageInput(
  node: InclusionNodeShape & { itemName: unknown; spec: { logic: unknown } | null; anchorConfirmedVia: string | null },
  primaryLanguage: string,
): ExportCoverageInput {
  return {
    ...toExportInclusionInput(node),
    agentConfirmed: node.anchorConfirmedVia === 'agent',
    written: isWrittenIn(
      { itemName: node.itemName as unknown as LocMap },
      node.spec ? { logic: node.spec.logic as unknown as LocMap } : null,
      primaryLanguage,
    ),
  };
}
