-- AlterTable
ALTER TABLE "Screen" ADD COLUMN     "lastVersionNumber" INTEGER NOT NULL DEFAULT 0;

-- Backfill: numbers already handed out stay taken.
UPDATE "Screen" s SET "lastVersionNumber" = v.max_number
FROM (SELECT "screenId", MAX("number") AS max_number FROM "ScreenVersion" GROUP BY "screenId") v
WHERE v."screenId" = s.id;
