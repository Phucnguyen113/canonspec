-- CreateTable
CREATE TABLE "AcceptanceCriterion" (
    "id" TEXT NOT NULL,
    "screenId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "sectionId" TEXT,
    "given" TEXT NOT NULL,
    "when" TEXT NOT NULL,
    "then" TEXT NOT NULL,
    "verify" TEXT NOT NULL DEFAULT 'manual',
    "status" TEXT NOT NULL DEFAULT 'confirmed',
    "order" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcceptanceCriterion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AcceptanceCriterionTarget" (
    "acId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,

    CONSTRAINT "AcceptanceCriterionTarget_pkey" PRIMARY KEY ("acId","nodeId")
);

-- CreateTable
CREATE TABLE "AcRevision" (
    "id" TEXT NOT NULL,
    "acId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "data" JSONB NOT NULL,

    CONSTRAINT "AcRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScreenFixture" (
    "screenId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScreenFixture_pkey" PRIMARY KEY ("screenId")
);

-- CreateIndex
CREATE INDEX "AcceptanceCriterion_screenId_order_idx" ON "AcceptanceCriterion"("screenId", "order");

-- CreateIndex
CREATE UNIQUE INDEX "AcceptanceCriterion_screenId_number_key" ON "AcceptanceCriterion"("screenId", "number");

-- CreateIndex
CREATE INDEX "AcceptanceCriterionTarget_nodeId_idx" ON "AcceptanceCriterionTarget"("nodeId");

-- CreateIndex
CREATE INDEX "AcRevision_acId_createdAt_idx" ON "AcRevision"("acId", "createdAt");

-- AddForeignKey
ALTER TABLE "AcceptanceCriterion" ADD CONSTRAINT "AcceptanceCriterion_screenId_fkey" FOREIGN KEY ("screenId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcceptanceCriterion" ADD CONSTRAINT "AcceptanceCriterion_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "Section"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcceptanceCriterionTarget" ADD CONSTRAINT "AcceptanceCriterionTarget_acId_fkey" FOREIGN KEY ("acId") REFERENCES "AcceptanceCriterion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcceptanceCriterionTarget" ADD CONSTRAINT "AcceptanceCriterionTarget_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcRevision" ADD CONSTRAINT "AcRevision_acId_fkey" FOREIGN KEY ("acId") REFERENCES "AcceptanceCriterion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcRevision" ADD CONSTRAINT "AcRevision_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreenFixture" ADD CONSTRAINT "ScreenFixture_screenId_fkey" FOREIGN KEY ("screenId") REFERENCES "Screen"("id") ON DELETE CASCADE ON UPDATE CASCADE;
