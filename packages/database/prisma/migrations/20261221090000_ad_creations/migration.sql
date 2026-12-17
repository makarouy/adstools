-- Carousel ads created through the Meta Marketing API (as PAUSED drafts).
-- New table only; additive and idempotent.
CREATE TABLE IF NOT EXISTS "ad_creations" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "created_by_id" UUID,
    "social_account_id" UUID NOT NULL,
    "page_id" TEXT NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "step" TEXT,
    "spec" JSONB NOT NULL,
    "result" JSONB,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ad_creations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ad_creations_workspace_id_created_at_idx" ON "ad_creations"("workspace_id", "created_at");
DO $$ BEGIN
  ALTER TABLE "ad_creations" ADD CONSTRAINT "ad_creations_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
