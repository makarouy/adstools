import { createReadStream, createWriteStream } from "node:fs";
import { stat, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@socialflow/database";
import {
  classifyUrl,
  oembedEndpoint,
  presign,
  s3ConfigFromEnv,
} from "@socialflow/shared";
import { safeDownload, safeFetchJson } from "../net/safe-fetch";

/**
 * Import one media URL into the workspace's media library.
 *
 * - direct / cloud / generic  → SSRF-safe download → validate → upload to S3 →
 *   the MediaAsset becomes READY and is publishable.
 * - social                    → fetch public oEmbed metadata (title/thumbnail)
 *   and mark the asset PREVIEW_ONLY with a clear reason, so the UI can offer the
 *   fallback (connect account / upload the original). We never download the
 *   video from a social page.
 */
const EXT_BY_MIME: Record<string, string> = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/x-m4v": "m4v",
  "video/x-matroska": "mkv",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

export async function processImportJob(
  prisma: PrismaClient,
  mediaAssetId: string,
): Promise<{ status: string }> {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: mediaAssetId } });
  if (!asset) return { status: "missing" };
  if (asset.status === "READY" || asset.status === "PREVIEW_ONLY") {
    return { status: "skipped" }; // idempotent
  }
  const sourceUrl = asset.sourceUrl ?? "";
  const c = classifyUrl(sourceUrl);
  console.log(`Import ${asset.id}: ${c.kind} ${c.platform ?? ""}`.trim());

  try {
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { status: "PROCESSING" } });

    if (c.kind === "invalid") {
      throw new Error("The link is not a valid http(s) URL.");
    }

    // Social links: metadata only, never a download.
    if (c.kind === "social" && c.platform) {
      const oe = oembedEndpoint(c.platform, sourceUrl);
      let meta: Record<string, unknown> = {};
      if (oe && !oe.needsToken) {
        try {
          const json = (await safeFetchJson(oe.endpoint)) as Record<string, unknown>;
          meta = {
            title: json.title,
            thumbnail: json.thumbnail_url,
            author: json.author_name,
            provider: json.provider_name,
          };
        } catch {
          /* metadata is best-effort */
        }
      }
      await prisma.mediaAsset.update({
        where: { id: asset.id },
        data: {
          status: "PREVIEW_ONLY",
          mimeType: "video/unknown",
          importError: c.reason ?? "This platform does not allow direct import.",
          metadata: { ...meta, platform: c.platform, kind: "social", sourceUrl },
        },
      });
      return { status: "preview_only" };
    }

    // Downloadable: stream to a temp file, validate, then upload to S3.
    const tmp = join(tmpdir(), `sfimport-${randomUUID()}`);
    const sink = createWriteStream(tmp);
    let result;
    try {
      result = await safeDownload(c.fetchUrl, sink, {
        allowedTypePrefixes: ["video/", "image/jpeg", "image/png", "image/webp", "image/gif", "application/octet-stream"],
      });
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    const size = (await stat(tmp)).size;
    const ext = EXT_BY_MIME[result.contentType] ?? "mp4";
    const objectKey = `workspaces/${asset.workspaceId}/imports/${asset.id}.${ext}`;

    // Upload the downloaded file to object storage with a presigned PUT,
    // streaming from disk (files can be up to MAX_IMPORT_BYTES).
    console.log(`Import ${asset.id}: downloaded ${size} bytes (${result.contentType}), uploading`);
    const putUrl = new URL(presign(s3ConfigFromEnv(), "PUT", objectKey, 900));
    try {
      await putFile(putUrl, tmp, size, result.contentType);
    } finally {
      await rm(tmp, { force: true });
    }
    console.log(`Import ${asset.id}: stored as ${objectKey}`);

    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: {
        status: "READY",
        objectKey,
        mimeType: result.contentType,
        sizeBytes: BigInt(size),
        importError: null,
        metadata: { kind: c.kind, sourceUrl },
      },
    });
    return { status: "ready" };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Import failed";
    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: { status: "FAILED", importError: message },
    });
    return { status: "failed" };
  }
}

/** Stream a local file to a presigned PUT URL. Rejects on non-2xx or timeout. */
async function putFile(url: URL, path: string, size: number, contentType: string): Promise<void> {
  const lib = url.protocol === "https:" ? https : http;
  await new Promise<void>((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method: "PUT",
        headers: { "Content-Type": contentType, "Content-Length": String(size) },
        signal: AbortSignal.timeout(30 * 60_000),
      },
      (res) => {
        res.resume();
        res.on("end", () => {
          const code = res.statusCode ?? 0;
          if (code >= 200 && code < 300) resolve();
          else reject(new Error(`Storage upload failed (HTTP ${code})`));
        });
      },
    );
    req.on("error", reject);
    pipeline(createReadStream(path), req).catch(reject);
  });
}
