-- Guards against double-import at the DB level (see schema.prisma comment on Node):
-- an app-layer "count existing nodes first" check alone is a check-then-act race.
-- Postgres treats multiple NULLs as distinct, so this never constrains hand-authored
-- nodes (figmaNodeId null).
CREATE UNIQUE INDEX "Node_screenId_figmaNodeId_key" ON "Node"("screenId", "figmaNodeId");
