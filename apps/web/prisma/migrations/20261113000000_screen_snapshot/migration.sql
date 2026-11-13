-- CreateTable
CREATE TABLE "ScreenSnapshot" (
    "id" TEXT NOT NULL,
    "screenId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScreenSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ScreenSnapshot_screenId_pinned_createdAt_idx" ON "ScreenSnapshot"("screenId", "pinned", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ScreenSnapshot_screenId_fingerprint_key" ON "ScreenSnapshot"("screenId", "fingerprint");

-- AddForeignKey
ALTER TABLE "ScreenSnapshot" ADD CONSTRAINT "ScreenSnapshot_screenId_fkey" FOREIGN KEY ("screenId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;
