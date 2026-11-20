// Per-test cleanup for the core-unit harness (2026-08-27-mcp-write-tools, phase 2). Same table
// list/order as tests/mcp/global-setup.ts's truncateFixtureTables -- CASCADE covers the FK
// graph in one statement. Called from each core test file's beforeEach, not once globally:
// fileParallelism:false (vitest.config.ts) means test files never run concurrently against
// this shared DB, but tests WITHIN a file still need a clean slate between cases.
import { prisma } from '@/lib/prisma';

export async function resetUnitTestDb(): Promise<void> {
  await prisma.$executeRawUnsafe(
    `TRUNCATE TABLE "ChangeRequestEvent", "ChangeRequestMember", "ChangeRequest", "AcRevision", "AcceptanceCriterionTarget", "AcceptanceCriterion", "ScreenFixture", "NarrativeReviewEvent", "FlowStepActor", "FlowStep", "Actor", "Flow", "ProjectOverview", "UsageEvent", "ProjectMemberGrant", "ProjectTeamGrant", "TeamMember", "Team", "NodeComment", "SpecRevision", "Spec", "Node", "FigmaCandidate", "FigmaSnapshot", ` +
      `"Design", "Section", "ReviewEvent", "ScreenVersion", "ScreenSnapshot", "Screen", "Project", "ApiKey", "FigmaCredential", ` +
      `"Account", "Session", "User" RESTART IDENTITY CASCADE`,
  );
}
