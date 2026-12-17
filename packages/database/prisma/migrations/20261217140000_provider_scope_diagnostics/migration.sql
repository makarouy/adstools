ALTER TABLE "social_accounts"
  ADD COLUMN "provider_scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "scopes_checked_at" TIMESTAMP(3);
