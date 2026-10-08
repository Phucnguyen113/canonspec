-- AlterTable
ALTER TABLE "Node" ADD COLUMN     "figmaName" TEXT,
ADD COLUMN     "nestedInId" TEXT,
ADD COLUMN     "textContent" TEXT;

-- CreateTable
CREATE TABLE "FigmaCredential" (
    "userId" TEXT NOT NULL,
    "encryptedToken" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FigmaCredential_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "Node_nestedInId_idx" ON "Node"("nestedInId");

-- AddForeignKey
ALTER TABLE "Node" ADD CONSTRAINT "Node_nestedInId_fkey" FOREIGN KEY ("nestedInId") REFERENCES "Node"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FigmaCredential" ADD CONSTRAINT "FigmaCredential_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
