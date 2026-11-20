-- AlterTable
ALTER TABLE "ScreenVersion" ADD COLUMN     "changeRequestId" TEXT;

-- CreateIndex
CREATE INDEX "ScreenVersion_changeRequestId_idx" ON "ScreenVersion"("changeRequestId");

-- AddForeignKey
ALTER TABLE "ScreenVersion" ADD CONSTRAINT "ScreenVersion_changeRequestId_fkey" FOREIGN KEY ("changeRequestId") REFERENCES "ChangeRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
