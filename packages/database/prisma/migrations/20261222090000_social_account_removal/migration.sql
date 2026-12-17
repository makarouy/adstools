-- Removing a connected social account (confirmed by an emailed link).
-- Additive only: two enum values and one nullable column. No data is changed.
-- `ALTER TYPE ... ADD VALUE` runs inside a transaction on PostgreSQL 12+.
ALTER TYPE "ConnectionStatus" ADD VALUE IF NOT EXISTS 'REMOVED';
ALTER TYPE "VerificationPurpose" ADD VALUE IF NOT EXISTS 'SOCIAL_ACCOUNT_REMOVAL';
ALTER TABLE "verification_tokens" ADD COLUMN IF NOT EXISTS "subject_id" UUID;
