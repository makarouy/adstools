import { presign, s3ConfigFromEnv } from "@socialflow/shared";

/**
 * URL for an object in storage, used by social providers to fetch media
 * cloud-to-cloud. Prefer a configured public CDN, otherwise issue a short-lived
 * presigned GET so private S3 buckets do not need to be made public.
 */
export function s3PublicUrl(objectKey: string): string {
  const base = process.env.MEDIA_PUBLIC_BASE_URL;
  const encoded = objectKey.split("/").map(encodeURIComponent).join("/");
  if (base) return `${base.replace(/\/$/, "")}/${encoded}`;
  // Meta/Instagram fetch the file from their own infrastructure. A private
  // bucket's raw endpoint is not accessible to them, so sign the GET request.
  // Keep the expiry long enough for provider-side video processing.
  return presign(s3ConfigFromEnv(), "GET", objectKey, 60 * 60);
}
