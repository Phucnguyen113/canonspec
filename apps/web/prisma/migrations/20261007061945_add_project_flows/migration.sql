-- CreateTable
CREATE TABLE "ProjectOverview" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "body" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'draft',

    CONSTRAINT "ProjectOverview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Actor" (
    "id" TEXT NOT NULL,
    "overviewId" TEXT NOT NULL,
    "name" JSONB NOT NULL,
    "description" JSONB NOT NULL DEFAULT '{}',
    "order" INTEGER NOT NULL,

    CONSTRAINT "Actor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Flow" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" JSONB NOT NULL,
    "purpose" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "order" INTEGER NOT NULL,

    CONSTRAINT "Flow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlowStep" (
    "id" TEXT NOT NULL,
    "flowId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "screenId" TEXT,
    "designId" TEXT,
    "title" JSONB,
    "targetLabel" TEXT,
    "actorId" TEXT,
    "note" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "FlowStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NarrativeReviewEvent" (
    "id" TEXT NOT NULL,
    "flowId" TEXT,
    "overviewId" TEXT,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NarrativeReviewEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProjectOverview_projectId_key" ON "ProjectOverview"("projectId");

-- CreateIndex
CREATE INDEX "Actor_overviewId_idx" ON "Actor"("overviewId");

-- CreateIndex
CREATE INDEX "Flow_projectId_idx" ON "Flow"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "Flow_projectId_code_key" ON "Flow"("projectId", "code");

-- CreateIndex
CREATE INDEX "FlowStep_flowId_idx" ON "FlowStep"("flowId");

-- CreateIndex
CREATE INDEX "FlowStep_screenId_idx" ON "FlowStep"("screenId");

-- CreateIndex
CREATE INDEX "FlowStep_actorId_idx" ON "FlowStep"("actorId");

-- CreateIndex
CREATE INDEX "NarrativeReviewEvent_flowId_idx" ON "NarrativeReviewEvent"("flowId");

-- CreateIndex
CREATE INDEX "NarrativeReviewEvent_overviewId_idx" ON "NarrativeReviewEvent"("overviewId");

-- AddForeignKey
ALTER TABLE "ProjectOverview" ADD CONSTRAINT "ProjectOverview_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Actor" ADD CONSTRAINT "Actor_overviewId_fkey" FOREIGN KEY ("overviewId") REFERENCES "ProjectOverview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Flow" ADD CONSTRAINT "Flow_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowStep" ADD CONSTRAINT "FlowStep_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowStep" ADD CONSTRAINT "FlowStep_screenId_fkey" FOREIGN KEY ("screenId") REFERENCES "Screen"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowStep" ADD CONSTRAINT "FlowStep_designId_fkey" FOREIGN KEY ("designId") REFERENCES "Design"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowStep" ADD CONSTRAINT "FlowStep_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NarrativeReviewEvent" ADD CONSTRAINT "NarrativeReviewEvent_flowId_fkey" FOREIGN KEY ("flowId") REFERENCES "Flow"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NarrativeReviewEvent" ADD CONSTRAINT "NarrativeReviewEvent_overviewId_fkey" FOREIGN KEY ("overviewId") REFERENCES "ProjectOverview"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NarrativeReviewEvent" ADD CONSTRAINT "NarrativeReviewEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exactly one subject per review event: a flow or the project overview, never both/neither.
ALTER TABLE "NarrativeReviewEvent"
  ADD CONSTRAINT "NarrativeReviewEvent_one_subject"
  CHECK (("flowId" IS NOT NULL) <> ("overviewId" IS NOT NULL));
