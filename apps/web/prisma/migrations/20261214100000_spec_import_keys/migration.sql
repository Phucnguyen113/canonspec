-- AlterTable
ALTER TABLE "AcceptanceCriterion" ADD COLUMN     "externalKey" TEXT,
ADD COLUMN     "importHash" TEXT;

-- AlterTable
ALTER TABLE "Actor" ADD COLUMN     "externalKey" TEXT,
ADD COLUMN     "importHash" TEXT;

-- AlterTable
ALTER TABLE "Design" ADD COLUMN     "externalKey" TEXT,
ADD COLUMN     "importHash" TEXT;

-- AlterTable
ALTER TABLE "Node" ADD COLUMN     "externalKey" TEXT,
ADD COLUMN     "importHash" TEXT;

-- AlterTable
ALTER TABLE "ProjectOverview" ADD COLUMN     "importHash" TEXT;

-- AlterTable
ALTER TABLE "Question" ADD COLUMN     "externalKey" TEXT,
ADD COLUMN     "importHash" TEXT;

-- AlterTable
ALTER TABLE "SharedSpec" ADD COLUMN     "externalKey" TEXT,
ADD COLUMN     "importHash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "AcceptanceCriterion_screenId_externalKey_key" ON "AcceptanceCriterion"("screenId", "externalKey");

-- CreateIndex
CREATE UNIQUE INDEX "Actor_overviewId_externalKey_key" ON "Actor"("overviewId", "externalKey");

-- CreateIndex
CREATE UNIQUE INDEX "Design_screenId_externalKey_key" ON "Design"("screenId", "externalKey");

-- CreateIndex
CREATE UNIQUE INDEX "Node_screenId_externalKey_key" ON "Node"("screenId", "externalKey");

-- CreateIndex
CREATE UNIQUE INDEX "Question_projectId_externalKey_key" ON "Question"("projectId", "externalKey");

-- CreateIndex
CREATE UNIQUE INDEX "SharedSpec_projectId_externalKey_key" ON "SharedSpec"("projectId", "externalKey");

