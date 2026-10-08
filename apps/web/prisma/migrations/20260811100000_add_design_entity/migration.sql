-- DropForeignKey
ALTER TABLE "FigmaSnapshot" DROP CONSTRAINT "FigmaSnapshot_screenId_fkey";

-- DropIndex
DROP INDEX "FigmaSnapshot_screenId_key";

-- DropIndex
DROP INDEX "Node_screenId_figmaNodeId_key";

-- AlterTable
ALTER TABLE "FigmaSnapshot" DROP COLUMN "screenId",
ADD COLUMN     "designId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "Node" ADD COLUMN     "designId" TEXT;

-- AlterTable
ALTER TABLE "Screen" DROP COLUMN "backgroundImage",
DROP COLUMN "figmaFileKey",
DROP COLUMN "figmaNodeId",
DROP COLUMN "height",
DROP COLUMN "width";

-- CreateTable
CREATE TABLE "Design" (
    "id" TEXT NOT NULL,
    "screenId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "figmaFileKey" TEXT,
    "figmaNodeId" TEXT,
    "backgroundImage" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Design_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Design_screenId_idx" ON "Design"("screenId");

-- CreateIndex
CREATE UNIQUE INDEX "Design_screenId_figmaFileKey_figmaNodeId_key" ON "Design"("screenId", "figmaFileKey", "figmaNodeId");

-- CreateIndex
CREATE UNIQUE INDEX "FigmaSnapshot_designId_key" ON "FigmaSnapshot"("designId");

-- CreateIndex
CREATE INDEX "Node_designId_idx" ON "Node"("designId");

-- CreateIndex
CREATE UNIQUE INDEX "Node_designId_figmaNodeId_key" ON "Node"("designId", "figmaNodeId");

-- AddForeignKey
ALTER TABLE "Design" ADD CONSTRAINT "Design_screenId_fkey" FOREIGN KEY ("screenId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FigmaSnapshot" ADD CONSTRAINT "FigmaSnapshot_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Node" ADD CONSTRAINT "Node_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design"("id") ON DELETE SET NULL ON UPDATE CASCADE;

