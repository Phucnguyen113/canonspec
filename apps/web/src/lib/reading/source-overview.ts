// What the project source page shows (design 2026-12-22-spec-rewrite §5.9, §11): the imports, each
// screen's reading layer against its source, what the last import said per screen, and the acks
// still waiting for a person. The caller authorizes the project first.
import 'server-only';
import { prisma } from '@/lib/prisma';
import { listSourceAcks, type SourceAckView } from './ack';
import { screenAckWhere } from './element-keys';
import { newestFinishedSync, readingStatus } from './status';
import { TX_TIMEOUT_MS } from './tx-timeout';

export type SourceOverview = {
  /** Newest first, at most 20. */
  syncs: { id: string; ref: string | null; commit: string | null; dirty: boolean; finishedAt: string | null; exitCode: number | null }[];
  /** What the newest finished import reported; null when it stored no report this page can read. */
  last: { project: { status: string; error?: string }; screens: { screenId: string; status: string; error?: string; unclaimed: number }[] } | null;
  screens: {
    screenDbId: string;
    screenId: string;
    name: string;
    owned: boolean;
    stale: number;
    staleDropped: number;
    notRewritten: number;
    notShown: number;
    acks: number;
    acs: number;
    acsTestableNow: number;
  }[];
  /** The project parts (shared specs, overview, actors, flows). */
  project: { stale: number; notRewritten: number; notShown: number; acks: number };
  /** Waiting for review, whole project. */
  acks: SourceAckView[];
};

const SYNC_LIMIT = 20;

// `SourceSync.report` is whatever the CLI of that day sent: read only what has the expected shape.
const record = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const outcome = (v: Record<string, unknown>) => ({
  status: typeof v.status === 'string' ? v.status : 'unknown',
  ...(typeof v.error === 'string' ? { error: v.error } : {}),
});
const exitCodeOf = (report: unknown) => {
  const code = record(report).exitCode;
  return typeof code === 'number' ? code : null;
};

function lastReport(report: unknown): SourceOverview['last'] {
  const { project, screens } = record(report);
  if (!Array.isArray(screens)) return null;
  return {
    project: outcome(record(project)),
    screens: screens.map(record).flatMap((s) =>
      typeof s.screenId === 'string' ? [{ screenId: s.screenId, ...outcome(s), unclaimed: typeof s.unclaimed === 'number' ? s.unclaimed : 0 }] : [],
    ),
  };
}

/** Null: the project has no sync. */
export async function loadSourceOverview(projectId: string): Promise<SourceOverview | null> {
  // One transaction, so the counts and the acks are of the same moment.
  return prisma.$transaction(
    async (tx) => {
      const syncs = await tx.sourceSync.findMany({
        where: { projectId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: SYNC_LIMIT,
        select: { id: true, ref: true, commit: true, dirty: true, finishedAt: true, report: true },
      });
      if (!syncs.length) return null;

      const newest = await newestFinishedSync(tx, projectId);
      const newestReport = newest ? (await tx.sourceSync.findUniqueOrThrow({ where: { id: newest.id }, select: { report: true } })).report : null;
      const { acks } = await listSourceAcks(tx, { projectId, waiting: true });

      const rows = await tx.screen.findMany({ where: { projectId }, orderBy: { screenId: 'asc' }, select: { id: true, screenId: true, name: true } });
      const screens: SourceOverview['screens'] = [];
      // One query at a time: an interactive transaction has a single connection.
      for (const s of rows) {
        const status = await readingStatus(tx, { projectId, scope: s.screenId });
        screens.push({
          screenDbId: s.id,
          screenId: s.screenId,
          name: s.name,
          owned: status.owned,
          stale: status.stale.length,
          staleDropped: status.dropped.filter((d) => d.stale).length,
          notRewritten: status.notRewritten.length,
          notShown: status.notShown.length,
          acks: await tx.sourceAck.count({ where: { projectId, reviewedAt: null, ...screenAckWhere(s.screenId) } }),
          acs: await tx.acceptanceCriterion.count({ where: { screenId: s.id } }),
          // As runReadingChecks counts it: waiting on no question, or on one that is no longer open.
          acsTestableNow: await tx.acceptanceCriterion.count({ where: { screenId: s.id, OR: [{ waitQuestionId: null }, { waitQuestion: { status: { not: 'open' } } }] } }),
        });
      }

      const project = await readingStatus(tx, { projectId, scope: '' });
      return {
        syncs: syncs.map(({ report, finishedAt, ...s }) => ({ ...s, finishedAt: finishedAt?.toISOString() ?? null, exitCode: exitCodeOf(report) })),
        last: lastReport(newestReport),
        screens,
        project: {
          // Screen elements written from a `_common` piece are listed too: their screen's row counts them.
          stale: project.stale.filter((s) => s.screen === null).length,
          notRewritten: project.notRewritten.length,
          notShown: project.notShown.length,
          // Those no screen counted: an ack is a screen's or the project's.
          acks: acks.length - screens.reduce((n, s) => n + s.acks, 0),
        },
        acks,
      };
    },
    { timeout: TX_TIMEOUT_MS },
  );
}
