-- A flow step can name several product users (Actors), not just one: FlowStep.actorId moves to
-- the FlowStepActor join table. Order matters: create the table, copy every existing link,
-- and only then drop the old column, so no step loses its actor.

-- CreateTable
CREATE TABLE "FlowStepActor" (
    "stepId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,

    CONSTRAINT "FlowStepActor_pkey" PRIMARY KEY ("stepId","actorId")
);

-- CreateIndex
CREATE INDEX "FlowStepActor_actorId_idx" ON "FlowStepActor"("actorId");

-- AddForeignKey
ALTER TABLE "FlowStepActor" ADD CONSTRAINT "FlowStepActor_stepId_fkey" FOREIGN KEY ("stepId") REFERENCES "FlowStep"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowStepActor" ADD CONSTRAINT "FlowStepActor_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Backfill: every step's single actor becomes its first link.
INSERT INTO "FlowStepActor" ("stepId", "actorId") SELECT id, "actorId" FROM "FlowStep" WHERE "actorId" IS NOT NULL;

-- DropForeignKey
ALTER TABLE "FlowStep" DROP CONSTRAINT "FlowStep_actorId_fkey";

-- DropIndex
DROP INDEX "FlowStep_actorId_idx";

-- AlterTable
ALTER TABLE "FlowStep" DROP COLUMN "actorId";
