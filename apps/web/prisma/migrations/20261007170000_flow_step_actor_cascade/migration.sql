-- FlowStepActor.actor: RESTRICT -> CASCADE. With RESTRICT, deleting a project (or its overview)
-- failed once any step had a user: Postgres checks RESTRICT immediately during the cascade, so
-- Overview -> Actor reached the link rows before Flow -> FlowStep -> FlowStepActor removed them.
-- Refusing to delete an actor still used by steps stays in deleteActorCore (in-use count).

-- DropForeignKey
ALTER TABLE "FlowStepActor" DROP CONSTRAINT "FlowStepActor_actorId_fkey";

-- AddForeignKey
ALTER TABLE "FlowStepActor" ADD CONSTRAINT "FlowStepActor_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "Actor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
