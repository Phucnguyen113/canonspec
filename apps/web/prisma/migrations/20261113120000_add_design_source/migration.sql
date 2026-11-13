-- AlterTable
ALTER TABLE "Design" ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'figma',
ADD COLUMN     "sourceHash" TEXT;

-- AlterTable
ALTER TABLE "FigmaSnapshot" ALTER COLUMN "fileKey" DROP NOT NULL,
ALTER COLUMN "frameNodeId" DROP NOT NULL;

