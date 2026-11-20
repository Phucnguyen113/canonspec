-- AlterTable
ALTER TABLE "AcRevision" ADD COLUMN     "changeRequestId" TEXT;

-- AlterTable
ALTER TABLE "DesignRevision" ADD COLUMN     "changeRequestId" TEXT;

-- AlterTable
ALTER TABLE "NarrativeReviewEvent" ADD COLUMN     "changeRequestId" TEXT;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "nextChangeRequestNumber" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "ReviewEvent" ADD COLUMN     "changeRequestId" TEXT;

-- AlterTable
ALTER TABLE "SpecRevision" ADD COLUMN     "changeRequestId" TEXT;

-- CreateTable
CREATE TABLE "ChangeRequest" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdVia" TEXT NOT NULL DEFAULT 'ui',
    "scopeApprovedById" TEXT,
    "scopeApprovedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChangeRequestMember" (
    "id" TEXT NOT NULL,
    "changeRequestId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "targetCode" TEXT NOT NULL,
    "targetName" TEXT NOT NULL,
    "isNew" BOOLEAN NOT NULL DEFAULT false,
    "pending" BOOLEAN NOT NULL DEFAULT false,
    "baseline" JSONB,
    "openLockKey" TEXT,
    "addedById" TEXT NOT NULL,
    "addedVia" TEXT NOT NULL DEFAULT 'ui',
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChangeRequestMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChangeRequestEvent" (
    "id" TEXT NOT NULL,
    "changeRequestId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "note" TEXT,
    "data" JSONB,
    "actorId" TEXT NOT NULL,
    "via" TEXT NOT NULL DEFAULT 'ui',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChangeRequestEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ChangeRequest_projectId_status_idx" ON "ChangeRequest"("projectId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ChangeRequest_projectId_number_key" ON "ChangeRequest"("projectId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "ChangeRequestMember_openLockKey_key" ON "ChangeRequestMember"("openLockKey");

-- CreateIndex
CREATE INDEX "ChangeRequestMember_kind_targetId_idx" ON "ChangeRequestMember"("kind", "targetId");

-- CreateIndex
CREATE UNIQUE INDEX "ChangeRequestMember_changeRequestId_kind_targetId_key" ON "ChangeRequestMember"("changeRequestId", "kind", "targetId");

-- CreateIndex
CREATE INDEX "ChangeRequestEvent_changeRequestId_createdAt_idx" ON "ChangeRequestEvent"("changeRequestId", "createdAt");

-- CreateIndex
CREATE INDEX "AcRevision_changeRequestId_idx" ON "AcRevision"("changeRequestId");

-- CreateIndex
CREATE INDEX "DesignRevision_changeRequestId_idx" ON "DesignRevision"("changeRequestId");

-- CreateIndex
CREATE INDEX "NarrativeReviewEvent_changeRequestId_idx" ON "NarrativeReviewEvent"("changeRequestId");

-- CreateIndex
CREATE INDEX "ReviewEvent_changeRequestId_idx" ON "ReviewEvent"("changeRequestId");

-- CreateIndex
CREATE INDEX "SpecRevision_changeRequestId_idx" ON "SpecRevision"("changeRequestId");

-- AddForeignKey
ALTER TABLE "NarrativeReviewEvent" ADD CONSTRAINT "NarrativeReviewEvent_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReviewEvent" ADD CONSTRAINT "ReviewEvent_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpecRevision" ADD CONSTRAINT "SpecRevision_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcRevision" ADD CONSTRAINT "AcRevision_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignRevision" ADD CONSTRAINT "DesignRevision_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeRequest" ADD CONSTRAINT "ChangeRequest_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeRequestMember" ADD CONSTRAINT "ChangeRequestMember_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChangeRequestEvent" ADD CONSTRAINT "ChangeRequestEvent_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
