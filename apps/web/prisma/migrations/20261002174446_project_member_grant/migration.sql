
-- CreateTable
CREATE TABLE "ProjectMemberGrant" (
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "roles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectMemberGrant_pkey" PRIMARY KEY ("projectId","userId")
);

-- CreateIndex
CREATE INDEX "ProjectMemberGrant_userId_idx" ON "ProjectMemberGrant"("userId");

-- AddForeignKey
ALTER TABLE "ProjectMemberGrant" ADD CONSTRAINT "ProjectMemberGrant_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMemberGrant" ADD CONSTRAINT "ProjectMemberGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Backfill (the first data migration in this repo): nobody's access changes on migration day.
-- Until now every signed-in editor/reviewer could act on every project with their global role,
-- so each of them gets exactly that role on every project that exists. Admins need no row --
-- they hold every role everywhere. Projects created after this migration only get the grants
-- their creator hands out.
INSERT INTO "ProjectMemberGrant" ("projectId", "userId", "roles")
SELECT p."id", u."id", ARRAY[u."role"]::TEXT[]
FROM "Project" p CROSS JOIN "User" u
WHERE u."role" IN ('editor', 'reviewer');
