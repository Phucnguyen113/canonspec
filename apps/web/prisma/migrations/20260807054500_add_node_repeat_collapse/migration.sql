-- Repeated-structure collapse provenance (see schema.prisma Node comments):
-- figmaComponentId is the repeat-group key captured at import; collapsedIntoId points a
-- repeated sibling (table row / list item 2..N) at its kept representative. SET NULL on
-- representative deletion un-collapses the repeats instead of orphaning them.
ALTER TABLE "Node" ADD COLUMN "figmaComponentId" TEXT,
ADD COLUMN "collapsedIntoId" TEXT;

CREATE INDEX "Node_collapsedIntoId_idx" ON "Node"("collapsedIntoId");

ALTER TABLE "Node" ADD CONSTRAINT "Node_collapsedIntoId_fkey" FOREIGN KEY ("collapsedIntoId") REFERENCES "Node"("id") ON DELETE SET NULL ON UPDATE CASCADE;
