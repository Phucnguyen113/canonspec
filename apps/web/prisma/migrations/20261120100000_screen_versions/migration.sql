-- CreateTable
CREATE TABLE "ScreenVersion" (
    "id" TEXT NOT NULL,
    "screenId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "startedFromFingerprint" TEXT,
    "actorId" TEXT,
    "actorName" TEXT,
    "source" TEXT NOT NULL,
    "reason" TEXT,
    "events" JSONB NOT NULL DEFAULT '[]',
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScreenVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ScreenVersion_screenId_createdAt_idx" ON "ScreenVersion"("screenId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ScreenVersion_screenId_number_key" ON "ScreenVersion"("screenId", "number");

-- AddForeignKey
ALTER TABLE "ScreenVersion" ADD CONSTRAINT "ScreenVersion_screenId_fkey" FOREIGN KEY ("screenId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;
