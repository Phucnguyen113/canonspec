-- AlterTable
ALTER TABLE "Node" ADD COLUMN     "anchorStatus" TEXT NOT NULL DEFAULT 'none',
ALTER COLUMN "bbox" DROP NOT NULL;

-- CreateTable
CREATE TABLE "FigmaSnapshot" (
    "id" TEXT NOT NULL,
    "screenId" TEXT NOT NULL,
    "fileKey" TEXT NOT NULL,
    "frameNodeId" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FigmaSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FigmaCandidate" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "figmaNodeId" TEXT NOT NULL,
    "figmaName" TEXT NOT NULL,
    "itemType" TEXT NOT NULL,
    "textContent" TEXT,
    "bbox" JSONB NOT NULL,
    "zOrder" INTEGER NOT NULL,
    "badge" INTEGER NOT NULL,
    "figmaComponentId" TEXT,
    "nestedInFigmaId" TEXT,
    "collapsed" BOOLEAN NOT NULL DEFAULT false,
    "collapsedIntoFigmaId" TEXT,

    CONSTRAINT "FigmaCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FigmaSnapshot_screenId_key" ON "FigmaSnapshot"("screenId");

-- CreateIndex
CREATE INDEX "FigmaCandidate_snapshotId_idx" ON "FigmaCandidate"("snapshotId");

-- CreateIndex
CREATE UNIQUE INDEX "FigmaCandidate_snapshotId_figmaNodeId_key" ON "FigmaCandidate"("snapshotId", "figmaNodeId");

-- AddForeignKey
ALTER TABLE "FigmaSnapshot" ADD CONSTRAINT "FigmaSnapshot_screenId_fkey" FOREIGN KEY ("screenId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FigmaCandidate" ADD CONSTRAINT "FigmaCandidate_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "FigmaSnapshot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
