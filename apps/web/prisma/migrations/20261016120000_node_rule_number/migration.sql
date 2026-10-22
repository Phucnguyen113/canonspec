-- AlterTable
ALTER TABLE "Node" ADD COLUMN     "ruleNumber" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "Node_screenId_ruleNumber_key" ON "Node"("screenId", "ruleNumber");

-- backfill:start
UPDATE "Node" n SET "ruleNumber" = r.rn
FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY "screenId" ORDER BY "badgeNumber", id) AS rn
  FROM "Node" WHERE "specScope" = 'screen'
) r
WHERE n.id = r.id;
-- backfill:end
