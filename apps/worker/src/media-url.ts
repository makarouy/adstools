/**
 * Public URL for an object in storage, used to hand media to social providers
 * cloud-to-cloud. For production, front the bucket with a CDN and set
 * MEDIA_PUBLIC_BASE_URL. Falls back to the S3 endpoint for local dev.
 */
export function s3PublicUrl(objectKey: string): string {
  const base = process.env.MEDIA_PUBLIC_BASE_URL;
  const encoded = objectKey.split("/").map(encodeURIComponent).join("/");
  if (base) return `${base.replace(/\/$/, "")}/${encoded}`;
  const endpoint = (process.env.S3_ENDPOINT ?? "http://localhost:9000").replace(/\/$/, "");
  const bucket = process.env.S3_BUCKET ?? "socialflow";
  const forcePath = (process.env.S3_FORCE_PATH_STYLE ?? "true") === "true";
  if (forcePath) return `${endpoint}/${bucket}/${encoded}`;
  const u = new URL(endpoint);
  u.host = `${bucket}.${u.host}`;
  u.pathname = `/${encoded}`;
  return u.toString();
}
