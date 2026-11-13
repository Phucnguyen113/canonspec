// The one place every content-mutating core runs the fingerprint-gate sequence (2026-08-27-
// mcp-write-tools, phase 1's contract; red-team finding #1, the plan's single Critical
// finding). Centralized so the exact ordering -- check under the lock, mutate, recompute
// BEFORE commit -- can never drift between the 7 cores that need it. Never call
// `screenFingerprint` again after this returns; the caller's transaction is about to commit
// and the lock releases with it.
import type { PrismaTx } from '@/lib/prisma';
import { screenFingerprint } from '@/lib/agent-spec/build-input';
import { StaleFingerprintError } from '@/lib/mcp/write-guards';

export interface FingerprintGatedResult<T> {
  data: T;
  /** Present only when `expectedFingerprint` was supplied -- UI callers never pass one, so
   * they never pay the extra fingerprint-recompute query. */
  newFingerprint?: string;
}

/**
 * MUST be called only after the caller has already taken the screen's row lock in this same
 * transaction (`assertScreenEditable`, or review-core's raw `SELECT ... FOR UPDATE`) --
 * otherwise the fingerprint read below isn't guaranteed to see a consistent, unraced state.
 *
 * `expectedFingerprint === undefined` skips ALL fingerprint work (no query before, no query
 * after) -- this is what makes UI saves free of the extra cost (phase 1 decision 2).
 */
export async function runFingerprintGatedMutation<T>(
  tx: PrismaTx,
  screenId: string,
  expectedFingerprint: string | undefined,
  mutate: () => Promise<T>,
): Promise<FingerprintGatedResult<T>> {
  if (expectedFingerprint !== undefined) {
    const current = await screenFingerprint(screenId, tx);
    if (current !== expectedFingerprint) throw new StaleFingerprintError();
  }

  const data = await mutate();

  if (expectedFingerprint === undefined) return { data };
  const newFingerprint = await screenFingerprint(screenId, tx, { record: true });
  return { data, newFingerprint: newFingerprint ?? undefined };
}
