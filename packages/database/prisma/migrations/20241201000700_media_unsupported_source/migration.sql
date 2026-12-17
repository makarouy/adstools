-- A social link whose platform offers no authorized way to fetch the video file.
-- Additive and idempotent.
ALTER TYPE "MediaStatus" ADD VALUE IF NOT EXISTS 'UNSUPPORTED_SOURCE';
