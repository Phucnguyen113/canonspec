-- CreateTable
CREATE TABLE "UsageEvent" (
    "surface" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "actorId" TEXT,
    "projectId" TEXT,
    "screenId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UsageEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "UsageEvent_createdAt_idx" ON "UsageEvent"("createdAt");

-- CreateIndex
CREATE INDEX "UsageEvent_surface_name_createdAt_idx" ON "UsageEvent"("surface", "name", "createdAt");
