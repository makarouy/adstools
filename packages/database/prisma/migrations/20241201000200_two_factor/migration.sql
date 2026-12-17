-- Two-factor auth fields on users. Non-destructive: two nullable columns, no
-- data dropped or rewritten. IF NOT EXISTS makes it safe on a database that
-- already received these via `prisma db push`.

-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_factor_secret" TEXT;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "two_factor_enabled_at" TIMESTAMP(3);
