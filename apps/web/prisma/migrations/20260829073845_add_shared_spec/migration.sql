-- AlterTable
ALTER TABLE "Spec" ADD COLUMN     "sharedSpecId" TEXT;

-- CreateTable
CREATE TABLE "SharedSpec" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "logic" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SharedSpec_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SharedSpec_projectId_idx" ON "SharedSpec"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "SharedSpec_projectId_code_key" ON "SharedSpec"("projectId", "code");

-- CreateIndex
CREATE INDEX "Spec_sharedSpecId_idx" ON "Spec"("sharedSpecId");

-- AddForeignKey
ALTER TABLE "SharedSpec" ADD CONSTRAINT "SharedSpec_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Spec" ADD CONSTRAINT "Spec_sharedSpecId_fkey" FOREIGN KEY ("sharedSpecId") REFERENCES "SharedSpec"("id") ON DELETE SET NULL ON UPDATE CASCADE;
