// Coverage for one screen's export page -- the same summary the project ZIP preflight carries
// per screen, loaded on its own because the single-screen page has no preflight.
import 'server-only';
import { summarizeExportCoverage, type ExportCoverage } from '@screen-spec/shared';
import { prisma } from '@/lib/prisma';
import { toExportCoverageInput } from './export-inclusion-input';

export async function loadExportCoverage(screenId: string): Promise<ExportCoverage | null> {
  const screen = await prisma.screen.findUnique({
    where: { id: screenId },
    select: {
      project: { select: { primaryLanguage: true } },
      nodes: {
        select: {
          include: true,
          specScope: true,
          anchorStatus: true,
          anchorConfirmedVia: true,
          status: true,
          bbox: true,
          designId: true,
          itemName: true,
          spec: { select: { logic: true } },
        },
      },
    },
  });
  if (!screen) return null;
  return summarizeExportCoverage(
    screen.nodes.map((node) => toExportCoverageInput(node, screen.project.primaryLanguage)),
  );
}
