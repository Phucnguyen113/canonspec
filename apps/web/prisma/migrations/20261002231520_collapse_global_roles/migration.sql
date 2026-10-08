-- AlterTable
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'member';


-- Phase 2: the global role is admin | member. editor/reviewer stopped meaning anything per
-- project in phase 1 (ProjectMemberGrant carries those now, backfilled from these very values),
-- and from phase 2 they no longer decide who creates projects either -- team leads do.
UPDATE "User" SET "role" = 'member' WHERE "role" IN ('editor', 'reviewer');
