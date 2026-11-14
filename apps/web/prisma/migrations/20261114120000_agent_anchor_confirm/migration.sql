-- AlterTable
ALTER TABLE "Node" ADD COLUMN     "anchorConfirmedVia" TEXT,
ADD COLUMN     "anchorReviewNote" TEXT;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "allowAgentAnchorConfirm" BOOLEAN NOT NULL DEFAULT false;

-- Every anchor confirmed before this migration was confirmed by a person.
UPDATE "Node" SET "anchorConfirmedVia" = 'human' WHERE "anchorStatus" = 'confirmed';
