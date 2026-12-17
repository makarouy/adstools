-- Smart URL import: find duplicate links per workspace and recover imports a
-- worker restart left in PROCESSING. Additive and idempotent; existing rows get
-- updated_at = now().
ALTER TABLE "media_assets" ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS "media_assets_workspace_id_source_url_idx" ON "media_assets"("workspace_id", "source_url");
CREATE INDEX IF NOT EXISTS "media_assets_status_updated_at_idx" ON "media_assets"("status", "updated_at");
