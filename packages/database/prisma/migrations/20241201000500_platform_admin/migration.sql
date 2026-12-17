-- Platform admin flag. Additive, non-destructive.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "is_platform_admin" BOOLEAN NOT NULL DEFAULT false;
