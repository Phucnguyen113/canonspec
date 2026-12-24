-- AlterTable
ALTER TABLE "Section" ADD COLUMN     "importHash" TEXT;

-- CreateTable
CREATE TABLE "SourceSync" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "ref" TEXT,
    "commit" TEXT,
    "dirty" BOOLEAN NOT NULL DEFAULT false,
    "repoUrl" TEXT,
    "folderPath" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "report" JSONB,

    CONSTRAINT "SourceSync_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourcePiece" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "screenDbId" TEXT,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "lineStart" INTEGER NOT NULL,
    "lineEnd" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "firstSyncId" TEXT NOT NULL,
    "lastChangedSyncId" TEXT NOT NULL,
    "removedInSyncId" TEXT,

    CONSTRAINT "SourcePiece_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourcePieceRevision" (
    "id" TEXT NOT NULL,
    "pieceId" TEXT NOT NULL,
    "syncId" TEXT NOT NULL,
    "text" TEXT,
    "hash" TEXT,
    "lineStart" INTEGER,
    "lineEnd" INTEGER,
    "removed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourcePieceRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceLink" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "pieceId" TEXT,
    "mode" TEXT NOT NULL,
    "hashAtWrite" TEXT,
    "syncId" TEXT,
    "note" TEXT,
    "nodeId" TEXT,
    "acId" TEXT,
    "questionId" TEXT,
    "sectionId" TEXT,
    "screenDbId" TEXT,
    "sharedSpecId" TEXT,
    "overviewId" TEXT,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SourceLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SourceSync_projectId_runId_key" ON "SourceSync"("projectId", "runId");

-- CreateIndex
CREATE INDEX "SourcePiece_screenDbId_idx" ON "SourcePiece"("screenDbId");

-- CreateIndex
CREATE UNIQUE INDEX "SourcePiece_projectId_scope_key_key" ON "SourcePiece"("projectId", "scope", "key");

-- CreateIndex
CREATE INDEX "SourcePieceRevision_pieceId_hash_idx" ON "SourcePieceRevision"("pieceId", "hash");

-- CreateIndex
CREATE INDEX "SourceLink_nodeId_idx" ON "SourceLink"("nodeId");

-- CreateIndex
CREATE INDEX "SourceLink_acId_idx" ON "SourceLink"("acId");

-- CreateIndex
CREATE INDEX "SourceLink_questionId_idx" ON "SourceLink"("questionId");

-- CreateIndex
CREATE INDEX "SourceLink_sectionId_idx" ON "SourceLink"("sectionId");

-- CreateIndex
CREATE INDEX "SourceLink_screenDbId_idx" ON "SourceLink"("screenDbId");

-- CreateIndex
CREATE INDEX "SourceLink_sharedSpecId_idx" ON "SourceLink"("sharedSpecId");

-- CreateIndex
CREATE INDEX "SourceLink_overviewId_idx" ON "SourceLink"("overviewId");

-- CreateIndex
CREATE INDEX "SourceLink_actorId_idx" ON "SourceLink"("actorId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceLink_pieceId_nodeId_key" ON "SourceLink"("pieceId", "nodeId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceLink_pieceId_acId_key" ON "SourceLink"("pieceId", "acId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceLink_pieceId_questionId_key" ON "SourceLink"("pieceId", "questionId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceLink_pieceId_sectionId_key" ON "SourceLink"("pieceId", "sectionId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceLink_pieceId_screenDbId_key" ON "SourceLink"("pieceId", "screenDbId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceLink_pieceId_sharedSpecId_key" ON "SourceLink"("pieceId", "sharedSpecId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceLink_pieceId_overviewId_key" ON "SourceLink"("pieceId", "overviewId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceLink_pieceId_actorId_key" ON "SourceLink"("pieceId", "actorId");

-- AddForeignKey
ALTER TABLE "SourceSync" ADD CONSTRAINT "SourceSync_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcePiece" ADD CONSTRAINT "SourcePiece_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcePiece" ADD CONSTRAINT "SourcePiece_screenDbId_fkey" FOREIGN KEY ("screenDbId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcePiece" ADD CONSTRAINT "SourcePiece_firstSyncId_fkey" FOREIGN KEY ("firstSyncId") REFERENCES "SourceSync"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcePiece" ADD CONSTRAINT "SourcePiece_lastChangedSyncId_fkey" FOREIGN KEY ("lastChangedSyncId") REFERENCES "SourceSync"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcePiece" ADD CONSTRAINT "SourcePiece_removedInSyncId_fkey" FOREIGN KEY ("removedInSyncId") REFERENCES "SourceSync"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcePieceRevision" ADD CONSTRAINT "SourcePieceRevision_pieceId_fkey" FOREIGN KEY ("pieceId") REFERENCES "SourcePiece"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourcePieceRevision" ADD CONSTRAINT "SourcePieceRevision_syncId_fkey" FOREIGN KEY ("syncId") REFERENCES "SourceSync"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_pieceId_fkey" FOREIGN KEY ("pieceId") REFERENCES "SourcePiece"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_syncId_fkey" FOREIGN KEY ("syncId") REFERENCES "SourceSync"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_acId_fkey" FOREIGN KEY ("acId") REFERENCES "AcceptanceCriterion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "Question"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_screenDbId_fkey" FOREIGN KEY ("screenDbId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_sharedSpecId_fkey" FOREIGN KEY ("sharedSpecId") REFERENCES "SharedSpec"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_overviewId_fkey" FOREIGN KEY ("overviewId") REFERENCES "ProjectOverview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written (Prisma cannot express these).
-- A link names exactly one element; a 'dropped' link may name none.
ALTER TABLE "SourceLink" ADD CONSTRAINT "SourceLink_one_element_check" CHECK (
    num_nonnulls("nodeId", "acId", "questionId", "sectionId", "screenDbId", "sharedSpecId", "overviewId", "actorId") = 1
    OR ("mode" = 'dropped' AND num_nonnulls("nodeId", "acId", "questionId", "sectionId", "screenDbId", "sharedSpecId", "overviewId", "actorId") = 0)
);

-- One 'dropped' link per piece.
CREATE UNIQUE INDEX "SourceLink_pieceId_dropped_key" ON "SourceLink"("pieceId") WHERE "mode" = 'dropped';

-- A project delete reaches revisions two cascades down (Project -> SourcePiece -> revision),
-- after NO ACTION has already checked the deleted syncs. Deferring the check to commit fixes
-- that and still refuses to delete a sync that revisions point at.
ALTER TABLE "SourcePieceRevision" ALTER CONSTRAINT "SourcePieceRevision_syncId_fkey" DEFERRABLE INITIALLY DEFERRED;
