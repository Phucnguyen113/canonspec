// One-off backfill: apply repeated-structure collapse to a screen imported BEFORE the
// collapse existed, without re-importing (re-import would wipe curation and is blocked by
// the one-import-per-screen guard anyway).
//
// Instead of a lossy flat-DB heuristic, this re-runs the SAME extractNodes used by a
// fresh import against the screen's real Figma frame JSON, then maps the result back to
// the stored rows by figmaNodeId -- so backfill and fresh import agree by construction
// (the "backfill vs fresh-import parity" requirement in the plan). The frame JSON comes
// from either:
//   --fixture <path>   a captured /v1/files/:key/nodes response (offline, reproducible)
//   FIGMA_TOKEN env    a live fetch of the screen's stored figmaFileKey/figmaNodeId
//
// Rows whose subtree the collapse now skips entirely (descendants of collapsed rows) are
// flipped to include=false but keep collapsedIntoId=null: they are "excluded", not
// members of a promotable group -- their representative's subtree stands in for them.
//
// Usage (from apps/web):
//   pnpm exec tsx scripts/backfill-collapse.ts <screenId> [--fixture path/to/raw-nodes.json] [--dry-run]
//
// Idempotent: recomputes the full target state each run. Run BEFORE curation starts --
// a re-run overwrites include flags on collapsed members (i.e. undoes manual promotions).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { extractNodes, type FigmaNode } from '@screen-spec/shared';
import { PrismaClient } from '../src/generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

process.loadEnvFile(path.join(import.meta.dirname, '..', '.env'));

const args = process.argv.slice(2);
const screenId = args.find((a) => !a.startsWith('--'));
const fixtureFlag = args.indexOf('--fixture');
const fixturePath = fixtureFlag >= 0 ? args[fixtureFlag + 1] : null;
const dryRun = args.includes('--dry-run');

if (!screenId) {
  console.error('Usage: tsx scripts/backfill-collapse.ts <screenId> [--fixture <path>] [--dry-run]');
  process.exit(1);
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

async function loadFrame(fileKey: string, nodeId: string): Promise<FigmaNode> {
  if (fixturePath) {
    const raw = JSON.parse(readFileSync(fixturePath, 'utf8'));
    const doc = raw.nodes?.[nodeId]?.document;
    if (!doc) throw new Error(`Fixture ${fixturePath} has no document for node "${nodeId}".`);
    return doc as FigmaNode;
  }
  const token = process.env.FIGMA_TOKEN;
  if (!token) throw new Error('Provide --fixture <path> or set FIGMA_TOKEN for a live fetch.');
  const res = await fetch(`https://api.figma.com/v1/files/${fileKey}/nodes?ids=${encodeURIComponent(nodeId)}`, {
    headers: { 'X-Figma-Token': token },
  });
  if (!res.ok) throw new Error(`Figma API -> ${res.status} ${res.statusText}: ${await res.text()}`);
  const json = (await res.json()) as { nodes: Record<string, { document: FigmaNode } | undefined> };
  const doc = json.nodes[nodeId]?.document;
  if (!doc) throw new Error(`Figma file ${fileKey} has no node "${nodeId}".`);
  return doc;
}

async function main() {
  const screen = await prisma.screen.findUniqueOrThrow({ where: { id: screenId! } });
  // Multi-design pivot moved figmaFileKey/figmaNodeId off Screen onto Design; this script
  // predates multi-design, so it backfills against the primary (order 0) design.
  const design = await prisma.design.findFirst({ where: { screenId: screenId! }, orderBy: { order: 'asc' } });
  if (!design?.figmaFileKey || !design.figmaNodeId) {
    throw new Error(`Screen ${screenId} has no design with a figmaFileKey/figmaNodeId -- nothing to backfill.`);
  }

  const dbNodes = await prisma.node.findMany({ where: { screenId: screenId!, figmaNodeId: { not: null } } });
  const dbByFigmaId = new Map(dbNodes.map((n) => [n.figmaNodeId!, n]));
  console.log(`Screen "${screen.name}": ${dbNodes.length} imported rows, ${dbNodes.filter((n) => n.include).length} currently included.`);

  const frame = await loadFrame(design.figmaFileKey, design.figmaNodeId);
  const { candidates } = extractNodes(frame);

  // The stored rows were produced by the pre-collapse extractor on this same frame, so
  // every candidate must already exist as a row. A mismatch means the Figma frame changed
  // since import -- backfilling against different design content would silently corrupt
  // curation, so stop and point at re-import instead.
  const missing = candidates.filter((c) => !dbByFigmaId.has(c.figmaNodeId));
  if (missing.length > 0) {
    throw new Error(
      `${missing.length} extracted nodes have no stored row (e.g. "${missing[0].figmaName}" ${missing[0].figmaNodeId}). ` +
        'The Figma frame appears to have changed since import -- use a fresh import instead of backfill.',
    );
  }

  const byFigmaId = new Map(candidates.map((c) => [c.figmaNodeId, c]));
  const updates = new Map<string, { ids: string[]; data: { include?: boolean; collapsedIntoId?: string | null; figmaComponentId?: string | null } }>();
  const queue = (key: string, id: string, data: { include?: boolean; collapsedIntoId?: string | null; figmaComponentId?: string | null }) => {
    const entry = updates.get(key) ?? { ids: [], data };
    entry.ids.push(id);
    updates.set(key, entry);
  };

  let collapsedCount = 0;
  let subtreeExcluded = 0;
  for (const row of dbNodes) {
    const candidate = byFigmaId.get(row.figmaNodeId!);
    if (!candidate) {
      // Inside a collapsed member's subtree: excluded, not part of a promotable group.
      queue('subtree-excluded', row.id, { include: false, collapsedIntoId: null });
      subtreeExcluded++;
    } else if (candidate.collapsed && candidate.collapsedIntoFigmaId) {
      const rep = dbByFigmaId.get(candidate.collapsedIntoFigmaId);
      if (!rep) throw new Error(`Representative ${candidate.collapsedIntoFigmaId} has no stored row.`);
      queue(`collapsed:${rep.id}:${candidate.figmaComponentId ?? ''}`, row.id, {
        include: false,
        collapsedIntoId: rep.id,
        figmaComponentId: candidate.figmaComponentId ?? null,
      });
      collapsedCount++;
    } else if (row.collapsedIntoId) {
      // Collapsed by a previous run of an older extractor version but no longer a
      // collapse member -- un-collapse it so re-running after threshold/tolerance tuning
      // converges on the current target state instead of accreting stale groups.
      queue(`uncollapse:${candidate.figmaComponentId ?? ''}`, row.id, {
        include: true,
        collapsedIntoId: null,
        figmaComponentId: candidate.figmaComponentId ?? null,
      });
    } else if (candidate.figmaComponentId && candidate.figmaComponentId !== row.figmaComponentId) {
      queue(`component:${candidate.figmaComponentId}`, row.id, { figmaComponentId: candidate.figmaComponentId });
    }
  }

  const included = dbNodes.length - collapsedCount - subtreeExcluded;
  console.log(
    `Target state: ${included} included (representatives + non-repeated), ` +
      `${collapsedCount} collapsed group members, ${subtreeExcluded} excluded subtree descendants ` +
      `(${updates.size} batched updates).`,
  );

  if (dryRun) {
    console.log('Dry run -- no writes.');
    return;
  }

  await prisma.$transaction(
    [...updates.values()].map(({ ids, data }) => prisma.node.updateMany({ where: { id: { in: ids } }, data })),
  );

  const after = await prisma.node.count({ where: { screenId: screenId!, include: true } });
  console.log(`Done. Included nodes now: ${after}.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
