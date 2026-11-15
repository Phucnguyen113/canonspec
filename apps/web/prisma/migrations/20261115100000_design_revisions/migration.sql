-- CreateTable
CREATE TABLE "DesignRevision" (
    "id" TEXT NOT NULL,
    "designId" TEXT,
    "screenId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sectionLabel" TEXT,
    "renderWidth" INTEGER,
    "number" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "revertedFrom" INTEGER,
    "note" TEXT,
    "actorId" TEXT,
    "via" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sourceHash" TEXT,
    "imageHash" TEXT NOT NULL,
    "pool" JSONB NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "pinnedAt" TIMESTAMP(3),
    "pinnedEventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DesignRevision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DesignRevision_designId_pinned_createdAt_idx" ON "DesignRevision"("designId", "pinned", "createdAt");

-- CreateIndex
CREATE INDEX "DesignRevision_screenId_pinnedEventId_idx" ON "DesignRevision"("screenId", "pinnedEventId");

-- CreateIndex
CREATE UNIQUE INDEX "DesignRevision_designId_number_key" ON "DesignRevision"("designId", "number");

-- AddForeignKey
ALTER TABLE "DesignRevision" ADD CONSTRAINT "DesignRevision_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignRevision" ADD CONSTRAINT "DesignRevision_screenId_fkey" FOREIGN KEY ("screenId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DesignRevision" ADD CONSTRAINT "DesignRevision_pinnedEventId_fkey" FOREIGN KEY ("pinnedEventId") REFERENCES "ReviewEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
