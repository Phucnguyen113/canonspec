'use server';

// Detect-only Figma design drift check (2026-08-12-figma-design-drift, Phase 3). Re-fetches
// the design's frame from Figma, diffs it against the saved candidate pool via
// packages/shared/diff-snapshot.ts, and persists only the resulting counts -- never touches
// Node/Design/FigmaCandidate. Reconciliation/apply is out of scope for this round; see
// plan.md's Out of Scope.
import type { DriftReport, DriftSummary } from '@screen-spec/shared';
import { resolveScreenFrame } from '@/lib/figma/client';
import { decryptFigmaToken } from '@/lib/figma/token';
import { authorize } from '@/lib/project-access';
import { previewResync } from '@/lib/design-ingest';
import { prisma } from '@/lib/prisma';
import { withUsage } from '@/lib/usage/with-usage';

export type { DriftSummary } from '@screen-spec/shared';

export type DriftCheckResult =
  | { status: 'ok'; report: DriftReport; summary: DriftSummary; checkedAt: string }
  | { status: 'error'; message: string };

export const checkDesignDrift = withUsage('checkDesignDrift', async (designId: string): Promise<DriftCheckResult> => {
  try {
    // First statement in the action, before any lookup: an unauthenticated caller must not
    // be able to probe which design ids exist by comparing error messages.
    const { user: { id: userId } } = await authorize({ designId }, ['editor']);

    const design = await prisma.design.findUniqueOrThrow({
      where: { id: designId },
      include: { figmaSnapshot: true },
    });

    if (design.source !== 'figma' || !design.figmaFileKey || !design.figmaNodeId) {
      return { status: 'error', message: 'This design was not imported from Figma -- nothing to check.' };
    }
    if (!design.figmaSnapshot?.frameNodeId) {
      return { status: 'error', message: 'This design has no saved Figma snapshot -- nothing to check.' };
    }

    const credential = await prisma.figmaCredential.findUnique({ where: { userId } });
    if (!credential) {
      return { status: 'error', message: 'Save a Figma access token first.' };
    }
    const token = decryptFigmaToken(credential.encryptedToken);

    // frameNodeId (not design.figmaNodeId) is the root actually resolved at import time --
    // import's corrected-URL path can jump to an enclosing frame/instance, so this id is
    // already a usable screen root. trustedRoot skips the enclosing-root walk-up that a
    // root INSTANCE (a section-hosted modal) would otherwise re-trigger on every check --
    // a whole-file fetch measured at ~7.5s / 20MB on a real production file.
    const { frame } = await resolveScreenFrame(design.figmaFileKey, design.figmaSnapshot.frameNodeId, token, { trustedRoot: true });
    const { report, summary, checkedAt } = await previewResync(designId, frame);
    return { status: 'ok', report, summary, checkedAt: checkedAt.toISOString() };
  } catch (err) {
    return { status: 'error', message: err instanceof Error ? err.message : 'Drift check failed' };
  }
});
