import { createWriteStream } from "node:fs";
import { stat, rm, open } from "node:fs/promises";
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

    // Upload the downloaded file to object storage with a presigned PUT.
    const cfg = s3ConfigFromEnv();
    const putUrl = presign(cfg, "PUT", objectKey, 900);
    const fh = await open(tmp, "r");
    try {
      const put = await fetch(putUrl, {
        method: "PUT",
        headers: { "Content-Type": result.contentType, "Content-Length": String(size) },
        body: fh.readableWebStream() as unknown as BodyInit,
        duplex: "half",
      } as RequestInit);
      if (!put.ok) throw new Error(`Storage upload failed (HTTP ${put.status})`);
    } finally {
      await fh.close();
      await rm(tmp, { force: true });
    }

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
