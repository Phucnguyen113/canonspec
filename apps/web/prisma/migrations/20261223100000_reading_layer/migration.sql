-- AlterTable
ALTER TABLE "AcceptanceCriterion" ADD COLUMN     "title" TEXT,
ADD COLUMN     "waitQuestionId" TEXT;

-- AlterTable
ALTER TABLE "Flow" ADD COLUMN     "externalKey" TEXT;

-- AlterTable
ALTER TABLE "Node" ADD COLUMN     "noBoxReason" TEXT;

-- AlterTable
ALTER TABLE "Question" ADD COLUMN     "issue" JSONB;

-- AlterTable
ALTER TABLE "SourceLink" ADD COLUMN     "flowId" TEXT;

-- AlterTable
ALTER TABLE "Spec" ADD COLUMN     "facts" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "gaps" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "SourceAck" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "elementKind" TEXT NOT NULL,
    "elementId" TEXT NOT NULL,
    "elementKey" TEXT NOT NULL,
    "pieceKey" TEXT NOT NULL,
    "fromHash" TEXT,
    "toHash" TEXT NOT NULL,
    "syncId" TEXT,
    "note" TEXT NOT NULL,
    "actorId" TEXT,
    "via" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" TEXT,

    CONSTRAINT "SourceAck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SourceAck_projectId_reviewedAt_idx" ON "SourceAck"("projectId", "reviewedAt");

-- CreateIndex
CREATE INDEX "AcceptanceCriterion_waitQuestionId_idx" ON "AcceptanceCriterion"("waitQuestionId");

-- CreateIndex
CREATE UNIQUE INDEX "Flow_projectId_externalKey_key" ON "Flow"("projectId", "externalKey");

-- CreateIndex
CREATE UNIQUE INDEX "SourceLink_pieceId_flowId_key" ON "SourceLink"("pieceId", "flowId");

-- AddForeignKey
ALTER TABLE "AcceptanceCriterion" ADD CONSTRAINT "AcceptanceCriterion_waitQuestionId_fkey" FOREIGN KEY ("waitQuestionId") REFERENCES "Question"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceAck" ADD CONSTRAINT "SourceAck_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceAck" ADD CONSTRAINT "SourceAck_syncId_fkey" FOREIGN KEY ("syncId") REFERENCES "SourceSync"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Hand-written (Prisma cannot express it): part 1's one-element rule, now with flows.
ALTER TABLE "SourceLink" DROP CONSTRAINT "SourceLink_one_element_check";
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_one_element_check" CHECK (
    num_nonnulls("nodeId", "acId", "questionId", "sectionId", "screenDbId", "sharedSpecId", "overviewId", "actorId", "flowId") = 1
    OR ("mode" = 'dropped' AND num_nonnulls("nodeId", "acId", "questionId", "sectionId", "screenDbId", "sharedSpecId", "overviewId", "actorId", "flowId") = 0)
);
