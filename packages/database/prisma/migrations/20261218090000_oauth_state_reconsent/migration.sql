-- Permission re-consent: remember which existing account an OAuth flow is for,
-- so the callback can require the same provider identity. Additive, nullable,
-- idempotent; existing rows and flows are unaffected.
ALTER TABLE "social_oauth_states" ADD COLUMN IF NOT EXISTS "account_id" UUID;
ALTER TABLE "social_oauth_states" ADD COLUMN IF NOT EXISTS "intent" TEXT;
