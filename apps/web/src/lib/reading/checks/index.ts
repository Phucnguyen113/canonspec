// The reading checks (design 2026-12-22-spec-rewrite §5.7): a screen's (or the project parts')
// reading layer read once (`load.ts`), the deterministic checks run on it (`rules.ts`), and the
// counts. Run after every reading write, inside its transaction (an error refuses the write), and
// by `check_reading` / `canonspec check`.
import 'server-only';
import { Prisma } from '@/generated/prisma/client';
import type { PrismaTx } from '@/lib/prisma';
import { BusinessError } from '@/lib/spec-write/errors';
import { screenAckWhere } from '@/lib/reading/element-keys';
import { readingStatus, type ReadingStatus } from '@/lib/reading/status';
import { loadProjectModel, loadScreenModel } from './load';
import { PROJECT_CHECKS, runChecks } from './rules';
import type { CheckResult } from './types';

export { CHECK_IDS, type CheckId, type CheckResult, type Finding } from './types';

/** Acknowledged source changes no person has reviewed yet: the screen's (its elements and dropped pieces), or the whole project's. */
const acksWaitingReview = (tx: PrismaTx, projectId: string, screenId?: string) =>
  tx.sourceAck.count({ where: { projectId, reviewedAt: null, ...(screenId !== undefined ? screenAckWhere(screenId) : {}) } });

/**
 * Runs inside the caller's transaction, after the write, so it sees the rows as written. `status`:
 * the screen's reading status when the caller has already read it.
 */
export async function runReadingChecks(tx: PrismaTx, args: { projectId: string; screenDbId: string }, status?: ReadingStatus): Promise<CheckResult> {
  const screen = await tx.screen.findUniqueOrThrow({ where: { id: args.screenDbId }, select: { screenId: true } });
  const read = status ?? (await readingStatus(tx, { projectId: args.projectId, scope: screen.screenId }));
  const [model, acsTestableNow, issues, acks] = await Promise.all([
    loadScreenModel(tx, { ...args, screenId: screen.screenId, status: read }),
    // Testable now: waiting on no question, or on one that is no longer open.
    tx.acceptanceCriterion.count({ where: { screenId: args.screenDbId, OR: [{ waitQuestionId: null }, { waitQuestion: { status: { not: 'open' } } }] } }),
    tx.question.count({ where: { screenId: args.screenDbId, issue: { not: Prisma.AnyNull } } }),
    acksWaitingReview(tx, args.projectId, screen.screenId),
  ]);
  return {
    ...runChecks(model),
    counts: {
      cards: model.items.length,
      parts: model.parts.length,
      acs: model.acs.length,
      acsTestableNow,
      issues,
      stale: read.stale.length,
      staleDropped: read.dropped.filter((d) => d.stale).length,
      notShown: read.notShown.length,
      notRewritten: read.notRewritten.length,
      acksWaitingReview: acks,
    },
  };
}

/** The project parts (shared specs, overview, actors, flows): the text checks and coverage. */
export async function runProjectReadingChecks(tx: PrismaTx, projectId: string, status?: ReadingStatus): Promise<CheckResult> {
  const read = status ?? (await readingStatus(tx, { projectId, scope: '' }));
  const [model, acks] = await Promise.all([loadProjectModel(tx, { projectId, status: read }), acksWaitingReview(tx, projectId)]);
  return {
    ...runChecks(model, PROJECT_CHECKS),
    counts: {
      cards: 0,
      parts: 0,
      acs: 0,
      acsTestableNow: 0,
      issues: 0,
      stale: read.stale.length,
      staleDropped: read.dropped.filter((d) => d.stale).length,
      notShown: read.notShown.length,
      notRewritten: read.notRewritten.length,
      acksWaitingReview: acks,
    },
  };
}

/** Refuses a write that would leave error findings (the caller's transaction rolls back). */
export function refuseOnErrors(check: CheckResult): void {
  if (!check.errors.length) return;
  throw new BusinessError(`check failed: ${check.errors.map((f) => `${f.check} ${f.key}: ${f.message}`).join('; ')}`);
}
