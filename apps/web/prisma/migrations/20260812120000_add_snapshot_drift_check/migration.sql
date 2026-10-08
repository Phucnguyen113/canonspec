-- AlterTable
ALTER TABLE "FigmaSnapshot" ADD COLUMN     "lastCheckedAt" TIMESTAMP(3),
ADD COLUMN     "driftSummary" JSONB;
