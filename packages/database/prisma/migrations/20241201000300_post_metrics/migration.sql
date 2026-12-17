-- Analytics snapshots. Additive: a new table + FK, no existing data touched.

-- CreateTable
CREATE TABLE IF NOT EXISTS "post_metrics" (
    "id" UUID NOT NULL,
    "post_target_id" UUID NOT NULL,
    "provider" "Provider" NOT NULL,
    "provider_post_id" TEXT NOT NULL,
    "metrics" JSONB NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "post_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "post_metrics_post_target_id_fetched_at_idx" ON "post_metrics"("post_target_id", "fetched_at");

-- AddForeignKey
ALTER TABLE "post_metrics" ADD CONSTRAINT "post_metrics_post_target_id_fkey" FOREIGN KEY ("post_target_id") REFERENCES "post_targets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
