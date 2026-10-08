// Playwright globalTeardown for the MCP integration harness -- truncates exactly the tables
// global-setup seeded and deletes exactly the fixture image files it wrote (never a blanket
// `rm -rf uploads/`, which would delete a real developer's local design images too).
import { rm, unlink } from 'node:fs/promises';
import { FIXTURE_HANDOFF_PATH, FIXTURE_UPLOADS_DIR, TEST_DATABASE_URL, assertTestDatabase, createTestDbClient } from './fixtures';

export default async function globalTeardown(): Promise<void> {
  assertTestDatabase(TEST_DATABASE_URL);

  const db = await createTestDbClient();
  try {
    await db.query(
      `TRUNCATE TABLE "NarrativeReviewEvent", "FlowStepActor", "FlowStep", "Actor", "Flow", "ProjectOverview", "NodeComment", "SpecRevision", "Spec", "Node", "FigmaCandidate", "FigmaSnapshot", ` +
        `"Design", "Section", "ReviewEvent", "Screen", "Project", "ApiKey", "FigmaCredential", ` +
        `"Account", "Session", "User" RESTART IDENTITY CASCADE`,
    );
  } finally {
    await db.end();
  }

  // Exactly the fixture screen's fixture directory -- never a broader uploads/ sweep. `force`
  // tolerates a directory that never got created (e.g. setup failed before writing images) or
  // was already removed by a re-run.
  await rm(FIXTURE_UPLOADS_DIR, { recursive: true, force: true });

  await unlink(FIXTURE_HANDOFF_PATH).catch(() => {});
}
