// Loads the counts assessSubmitReadiness needs for one screen. Shared by review-core.ts (the
// gate) and the curate/view pages (the explanation), so the two can never disagree about how
// ready a screen is. Takes a tx so the core can read under the same lock it writes under.
import 'server-only';
import { assessSubmitReadiness, screenCompleteness, type LocMap, type SubmitReadiness } from '@canonspec/shared';
import { prisma, type PrismaClientExtended, type PrismaTx } from '@/lib/prisma';
import { countDesignChangesSinceApproval } from '@/lib/design-history/since-approval';

export async function loadSubmitReadiness(
  screenId: string,
  client: PrismaTx | PrismaClientExtended = prisma,
): Promise<SubmitReadiness | null> {
  const screen = await client.screen.findUnique({
    where: { id: screenId },
    select: {
      project: { select: { primaryLanguage: true } },
      _count: { select: { designs: true } },
      nodes: {
        where: { include: true },
        select: {
          id: true,
          itemName: true,
          sectionId: true,
          anchorStatus: true,
          anchorConfirmedVia: true,
          specScope: true,
          spec: { select: { logic: true } },
        },
      },
    },
  });
  if (!screen) return null;
  const counts = screenCompleteness(
    screen.nodes.map((node) => ({
      node: {
        id: node.id,
        itemName: node.itemName as unknown as LocMap,
        sectionId: node.sectionId,
        anchorStatus: node.anchorStatus,
        specScope: node.specScope,
      },
      spec: node.spec ? { logic: node.spec.logic as unknown as LocMap } : null,
    })),
    screen.project.primaryLanguage,
    { anchorsRequired: screen._count.designs > 0 },
  );
  // Informational only: counted from the same nodes, kept out of screenCompleteness so its
  // semantics stay as they were.
  const agentConfirmed = screen.nodes.filter(
    (n) => n.anchorStatus === 'confirmed' && n.anchorConfirmedVia === 'agent',
  ).length;
  // Informational too: the number only, so no diff runs (also on the submit gate's path).
  return assessSubmitReadiness(counts, agentConfirmed, await countDesignChangesSinceApproval(screenId, client));
}
