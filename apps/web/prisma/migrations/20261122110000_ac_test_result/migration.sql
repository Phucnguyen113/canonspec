-- AlterTable
ALTER TABLE "AcceptanceCriterion" ADD COLUMN     "lastBugId" TEXT,
ADD COLUMN     "lastNote" TEXT,
ADD COLUMN     "lastResult" TEXT,
ADD COLUMN     "lastTestedAt" TIMESTAMP(3),
ADD COLUMN     "lastTester" TEXT;
