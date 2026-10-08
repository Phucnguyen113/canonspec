-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "languages" TEXT[] DEFAULT ARRAY['vi', 'en', 'ja']::TEXT[],
ADD COLUMN     "primaryLanguage" TEXT NOT NULL DEFAULT 'vi';
