-- Publish-recovery change: duplicate-safe Instagram publishing.
--
-- Adds:
--   1. JobStatus.NEEDS_RECONCILIATION  — a job whose publish outcome is unknown
--      and must be reconciled, never blindly retried.
--   2. publish_jobs.phase              — recovery phase (container_building,
--      container_ready, publish_started, confirmed, recovered, ambiguous).
--   3. publish_jobs.provider_container_id — the IG media container id, kept so
--      an ambiguous publish can be reconciled against Meta.
--
-- Non-destructive: only ADDs an enum value and two nullable columns. No data is
-- dropped or rewritten. `IF NOT EXISTS` guards make this safe to run on a
-- database that already received these via `prisma db push`.
--
-- NOTE: `ALTER TYPE ... ADD VALUE` requires PostgreSQL 12+ to run inside the
-- transaction Prisma wraps each migration in. All supported SocialFlow targets
-- are PostgreSQL 14+.

-- AlterEnum
ALTER TYPE "JobStatus" ADD VALUE IF NOT EXISTS 'NEEDS_RECONCILIATION';

-- AlterTable
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "phase" TEXT;
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "provider_container_id" TEXT;
