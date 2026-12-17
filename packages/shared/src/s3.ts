import { createHash, createHmac } from "node:crypto";

/**
 * Minimal, dependency-free S3 SigV4 presigner for PUT and GET. Works with AWS
 * S3 and S3-compatible storage (MinIO). Enough to issue short-lived upload URLs
 * the browser PUTs to directly, and public-style GET URLs the worker hands to
 * the social providers.
 */

export interface S3Config {
  endpoint: string; // e.g. http://localhost:9000 or https://s3.amazonaws.com
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  forcePathStyle: boolean;
}

export function s3ConfigFromEnv(): S3Config {
  return {
    endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9000",
    region: process.env.S3_REGION ?? "us-east-1",
    bucket: process.env.S3_BUCKET ?? "socialflow",
    accessKey: process.env.S3_ACCESS_KEY ?? "",
    secretKey: process.env.S3_SECRET_KEY ?? "",
    forcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? "true") === "true",
  };
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: string): string {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

function objectUrl(cfg: S3Config, key: string): { url: URL; host: string } {
  const base = new URL(cfg.endpoint);
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  if (cfg.forcePathStyle) {
    base.pathname = `/${cfg.bucket}/${encodedKey}`;
  } else {
    base.host = `${cfg.bucket}.${base.host}`;
    base.pathname = `/${encodedKey}`;
  }
  return { url: base, host: base.host };
}

/**
 * Create a presigned URL (SigV4, query auth) for a single operation.
 * expiresSeconds is capped by AWS at 7 days.
 */
export function presign(
  cfg: S3Config,
  method: "PUT" | "GET" | "HEAD" | "DELETE",
  key: string,
  expiresSeconds = 900,
): string {
  const { url, host } = objectUrl(cfg, key);
  const now = new Date();
  const amzDate =
    now.toISOString().replace(/[:-]|\.\d{3}/g, "").slice(0, 15) + "Z";
  const dateStamp = amzDate.slice(0, 8);
  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`;

  url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  url.searchParams.set("X-Amz-Credential", `${cfg.accessKey}/${scope}`);
  url.searchParams.set("X-Amz-Date", amzDate);
  url.searchParams.set("X-Amz-Expires", String(expiresSeconds));
  url.searchParams.set("X-Amz-SignedHeaders", "host");

  const sortedQuery = [...url.searchParams.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(
      ([k, v]) =>
        `${encodeURIComponent(k)}=${encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    )
    .join("&");

  const canonicalRequest = [
    method,
    url.pathname,
    sortedQuery,
    `host:${host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmac(`AWS4${cfg.secretKey}`, dateStamp);
  const kRegion = hmac(kDate, cfg.region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning)
    .update(stringToSign, "utf8")
    .digest("hex");

  url.searchParams.set("X-Amz-Signature", signature);
  return url.toString();
}

/**
 * URL that social platforms (and browsers) fetch a stored object from. A
 * configured MEDIA_PUBLIC_BASE_URL (public bucket path or CDN) is used as-is;
 * otherwise a 1-hour presigned GET keeps a private bucket private. Shared by the
 * API and the worker so both always hand out the same kind of URL.
 */
export function mediaPublicUrl(objectKey: string, env: Record<string, string | undefined> = process.env): string {
  const encoded = objectKey.split("/").map(encodeURIComponent).join("/");
  const base = env.MEDIA_PUBLIC_BASE_URL;
  if (base) return `${base.replace(/\/$/, "")}/${encoded}`;
  return presign(s3ConfigFromEnv(), "GET", objectKey, 60 * 60);
}
