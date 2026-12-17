-- Publishing reliability: track when a publish phase started (bounded waits for
-- unclear provider results) and when a job last changed (stuck-job recovery).
-- Additive and idempotent; existing rows get updated_at = now().
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "phase_at" TIMESTAMP(3);
ALTER TABLE "publish_jobs" ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS "publish_jobs_status_updated_at_idx" ON "publish_jobs"("status", "updated_at");
