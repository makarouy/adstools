import { createReadStream, createWriteStream } from "node:fs";
import { createHash } from "node:crypto";
import { open as openFile, stat, rm } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@socialflow/database";
import {
  classifyUrl,
  decryptSecret,
  facebookVideoId,
  instagramShortcode,
  presign,
  s3ConfigFromEnv,
  sniffMediaType,
  SOCIAL_REASON,
  inspectSource,
  bestFormat,
  hostIs,
  redditAppToken,
  MEDIA_CDN_HOSTS,
  REDDIT_USER_AGENT,
  EXTRACTOR_PRESETS,
  isExtractorPreset,
  type ExtractorPreset,
  type Classification,
  type SourceContext,
} from "@socialflow/shared";
import { setting } from "../settings";
import { DownloadError, UnsafeUrlError, safeDownload, safeFetchJson, safeFetchText, safeRedirectLocation } from "../net/safe-fetch";
import { convertToH264Mp4, makeThumbnail, mergeAudioVideo, mp4DurationSec, probeMedia, type MediaProbe } from "../media-probe";
import { ExtractorError, ytdlpDownload, ytdlpInfo, type ExtractProgress, type ExtractedInfo } from "../extractors/ytdlp";

/**
 * Import one media URL into the workspace's media library as a real MediaAsset
 * file in object storage.
 *
 * - direct / cloud / generic links → SSRF-safe download, file-signature check,
 *   upload to storage.
 * - Facebook / Instagram links → fetched ONLY through the official Graph APIs,
 *   for videos owned by a Page / Instagram account connected to this workspace
 *   (Graph returns the file URL: Video `source`, IG Media `media_url`).
 * - Everything else (YouTube, TikTok, Threads, CapCut, or FB/IG content not
 *   owned by a connected account) → UNSUPPORTED_SOURCE with the reason; we show
 *   public oEmbed metadata where available and never download the video.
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
// Servers often mislabel video (e.g. .webm as audio/webm). These labels only
// let the download through; the file signature check decides what it really is.
const ALLOWED_PREFIXES = ["video/", "audio/webm", "audio/mp4", "image/jpeg", "image/png", "image/webp", "image/gif", "application/octet-stream", "binary/octet-stream"];
const GRAPH = () => `https://graph.facebook.com/${process.env.FB_API_VERSION ?? "v26.0"}`;

/**
 * Thrown when the platform gives no authorized access; becomes UNSUPPORTED_SOURCE.
 * meta.needs says what would fix it: "permission" (connect the owning Page or
 * Instagram account, then retry) or "original_file" (upload the file itself).
 */
export class UnsupportedSourceError extends Error {
  constructor(message: string, readonly meta: Record<string, unknown> = {}) {
    super(message);
  }
}

/** A failure retrying won't fix (link not shared, not found, not media): FAILED at once. */
export class PermanentImportError extends Error {}

/** The user canceled the import; the API already recorded it, so the worker writes nothing. */
export class CancelledImportError extends Error {}

const MAX_DURATION_SEC = Number(process.env.MAX_IMPORT_DURATION_SEC ?? 3 * 3600);
/** How often live download progress (bytes, speed, ETA) is written for the UI to poll. */
const progressIntervalMs = () => Number(process.env.IMPORT_PROGRESS_INTERVAL_MS ?? 1500);

/** A media URL (and every redirect hop) must stay on the platform's own CDN. */
function assertAllowedHost(url: string | undefined, hosts: string[] | undefined, what: string): void {
  if (!url || !hosts?.length) return;
  let h = "";
  try { h = new URL(url).hostname; } catch { /* invalid */ }
  if (!hosts.some((d) => hostIs(h, d))) {
    throw new PermanentImportError(`The ${what} came from an unexpected host (${h || "invalid"}), so it wasn't imported.`);
  }
}

const CLOUD_NAME: Record<string, string> = { google_drive: "Google Drive", dropbox: "Dropbox", onedrive: "OneDrive", s3: "S3", cloudinary: "Cloudinary" };

/** Turn a download failure into a clear, final message where the cause is certain. */
export function explainDownloadError(err: unknown, c: Classification): Error {
  if (err instanceof UnsafeUrlError) return new PermanentImportError("This link points to a private or local network address, which isn't allowed.");
  if (!(err instanceof DownloadError)) return err instanceof Error ? err : new Error(String(err));
  const where = c.cloud ? CLOUD_NAME[c.cloud] ?? "The site" : "The site";
  if (err.contentType?.startsWith("text/html")) {
    if (c.cloud === "google_drive") return new PermanentImportError("Google Drive returned a web page instead of the file. Share it as \"Anyone with the link\" (Viewer), or upload the file.");
    if (c.cloud) return new PermanentImportError(`${where} returned a web page instead of the file. Make sure the share link is public, or upload the file.`);
    return new PermanentImportError("This link opens a web page, not a media file. Use a direct link to the file, or upload it.");
  }
  if (err.httpStatus === 401 || err.httpStatus === 403) return new PermanentImportError(`${where} refused access (HTTP ${err.httpStatus}). The file may be private — share it publicly or upload it.`);
  if (err.httpStatus === 404 || err.httpStatus === 410) return new PermanentImportError(`${where} says the file doesn't exist (HTTP ${err.httpStatus}).`);
  if (/too large|exceeds/i.test(err.message)) return new PermanentImportError(`The file is larger than this server accepts (${Math.round(MAX_BYTES / 1e6)} MB).`);
  return err; // 5xx, timeouts: worth retrying
}
const MAX_BYTES = Number(process.env.MAX_IMPORT_BYTES ?? 2_000_000_000);

/** Side effects, injectable for tests. */
export interface ImportDeps {
  /** Download `url` to `path`; returns the server's content type. */
  download(url: string, path: string, onProgress?: (bytes: number, total: number | null) => void): Promise<{ contentType: string; finalUrl?: string }>;
  /** Upload the file at `path` to object storage under `objectKey`. */
  upload(objectKey: string, path: string, size: number, contentType: string): Promise<void>;
  /** GET a Graph API path with a token. */
  graph(path: string, params: Record<string, string>, token: string): Promise<unknown>;
  /** Public JSON (oEmbed, platform APIs). Headers carry API credentials; never logged. */
  fetchJson(url: string, init?: { headers?: Record<string, string> }): Promise<unknown>;
  /** Small text bodies (DASH manifests). */
  fetchText?(url: string, init?: { headers?: Record<string, string> }): Promise<string>;
  /** One redirect Location of a short link. */
  resolveRedirect?(url: string): Promise<string | null>;
  /** POST to a platform's fixed token endpoint (Reddit app token). */
  postForm?(url: string, body: string, headers: Record<string, string>): Promise<{ access_token?: string; expires_in?: number }>;
  /** Merge a video-only and an audio-only file into one MP4 (ffmpeg, stream copy). */
  merge?(videoPath: string, audioPath: string, outPath: string): Promise<void>;
  /** Duration/resolution/codecs (ffprobe). Optional: absent → built-in MP4 parser only. */
  probe?(path: string): Promise<MediaProbe | null>;
  /** Write a JPEG poster frame (ffmpeg). Optional: absent → no generated thumbnail. */
  thumbnail?(path: string, outPath: string, durationSec: number | null): Promise<boolean>;
  /** Confirm the stored object exists with exactly `size` bytes. Optional in tests. */
  verifyStored?(objectKey: string, size: number): Promise<void>;
  /** Media extractor (yt-dlp): metadata and real format list of a public YouTube/Facebook video. */
  extractInfo?(url: string): Promise<ExtractedInfo>;
  /** Media extractor: download with a preset into a temp dir the caller removes. */
  extract?(url: string, preset: ExtractorPreset, onProgress: (p: ExtractProgress) => void, signal: AbortSignal): Promise<{ dir: string; path: string; usedFallback: boolean }>;
  /** Re-encode to H.264/AAC MP4 (ffmpeg). */
  toH264?(inPath: string, outPath: string): Promise<void>;
}

export const defaultImportDeps: ImportDeps = {
  async download(url, path, onProgress) {
    const r = await safeDownload(url, createWriteStream(path), { allowedTypePrefixes: ALLOWED_PREFIXES, onProgress });
    return { contentType: r.contentType, finalUrl: r.finalUrl };
  },
  async upload(objectKey, path, size, contentType) {
    await putFile(new URL(presign(s3ConfigFromEnv(), "PUT", objectKey, 900)), path, size, contentType);
  },
  async graph(path, params, token) {
    const u = new URL(`${GRAPH()}/${path.replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number; error_subcode?: number } } | null;
    if (!res.ok || !body || body.error) {
      throw Object.assign(new Error(body?.error?.message ?? `Graph API HTTP ${res.status}`), { code: body?.error?.code, subcode: body?.error?.error_subcode, httpStatus: res.status });
    }
    return body;
  },
  fetchJson: (url, init) => safeFetchJson(url, init?.headers),
  fetchText: (url, init) => safeFetchText(url, init?.headers, "*/*"),
  resolveRedirect: (url) => safeRedirectLocation(url),
  async postForm(url, body, headers) {
    const res = await fetch(url, { method: "POST", body, headers, signal: AbortSignal.timeout(15_000), redirect: "error" });
    if (!res.ok) throw new Error(`Token endpoint HTTP ${res.status}`);
    return (await res.json()) as { access_token?: string; expires_in?: number };
  },
  merge: (v, a, out) => mergeAudioVideo(v, a, out),
  probe: (path) => probeMedia(path),
  thumbnail: (path, out, d) => makeThumbnail(path, out, d),
  extractInfo: (url) => ytdlpInfo(url),
  extract: (url, preset, onProgress, signal) => ytdlpDownload(url, preset, onProgress, { signal }),
  toH264: (i, o) => convertToH264Mp4(i, o),
  async verifyStored(objectKey, size) {
    const res = await fetch(presign(s3ConfigFromEnv(), "HEAD", objectKey, 60), { method: "HEAD", signal: AbortSignal.timeout(15_000) });
    const len = Number(res.headers.get("content-length"));
    if (!res.ok || len !== size) throw new Error(`Storage check failed after upload (HTTP ${res.status}, ${Number.isFinite(len) ? len : "?"} of ${size} bytes)`);
  },
};

/** validateMedia: what the file really is, by its first bytes, against what the server claimed. */
export function validateMedia(head: Uint8Array, claimedContentType: string, expected: "video" | "image" | "unknown" = "unknown"): string {
  const sniffed = sniffMediaType(head);
  if (!sniffed) throw new PermanentImportError(`This isn't a video or image file (the server sent ${claimedContentType || "an unknown type"}).`);
  const claimed = claimedContentType.split(";")[0]!.trim().toLowerCase();
  if ((claimed.startsWith("video/") || claimed.startsWith("image/")) && claimed.split("/")[0] !== sniffed.split("/")[0]) {
    throw new PermanentImportError(`The file content (${sniffed}) doesn't match what the server claimed (${claimed}).`);
  }
  if (expected !== "unknown" && sniffed.split("/")[0] !== expected) {
    throw new PermanentImportError(`The link points to ${sniffed.startsWith("image/") ? "an image" : "a video"}, not ${expected === "image" ? "an image" : "a video"}.`);
  }
  return sniffed;
}

type ResolvedSource = {
  fetchUrl: string;
  meta: Record<string, unknown>;
  /** Separate audio stream to merge into the video (Reddit DASH). */
  audioUrl?: string;
  /** Hosts the media (and its redirects) must come from. */
  allowedHosts?: string[];
  /** Fetch with the media extractor (yt-dlp) instead of a plain download. */
  extractor?: { url: string; preset: ExtractorPreset };
};

export async function processImportJob(
  prisma: PrismaClient,
  mediaAssetId: string,
  deps: ImportDeps = defaultImportDeps,
  retry: { attemptsMade: number; maxAttempts: number } = { attemptsMade: 0, maxAttempts: 1 },
): Promise<{ status: string }> {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: mediaAssetId } });
  if (!asset) return { status: "missing" };
  if (["READY", "PREVIEW_ONLY", "UNSUPPORTED_SOURCE"].includes(asset.status)) {
    return { status: "skipped" }; // idempotent
  }
  const sourceUrl = asset.sourceUrl ?? "";
  const c = classifyUrl(sourceUrl);
  console.log(`Import ${asset.id}: ${c.kind} ${c.platform ?? ""}`.trim());

  // Bookkeeping that must survive every metadata rewrite below.
  const prev = (asset.metadata && typeof asset.metadata === "object" && !Array.isArray(asset.metadata) ? asset.metadata : {}) as Record<string, unknown>;
  const keep: Record<string, unknown> = {};
  for (const k of ["jobId", "retries", "inputUrl", "recoveries"]) if (prev[k] !== undefined) keep[k] = prev[k];
  let stageMeta: Record<string, unknown> = { ...keep };
  // Cancellation is cooperative: the API marks the row; we check before every
  // write and every progress tick, and a running download is aborted.
  let canceled = false;
  const checkCanceled = async () => {
    const row = await prisma.mediaAsset.findUnique({ where: { id: asset.id } }).catch(() => null);
    const m = (row?.metadata ?? {}) as Record<string, unknown>;
    if (m.canceled === true) canceled = true;
    if (canceled) throw new CancelledImportError("Import canceled");
  };
  const setStage = async (stage: string, extra: Record<string, unknown> = {}) => {
    await checkCanceled();
    stageMeta = { ...stageMeta, ...extra, stage };
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { status: "PROCESSING", metadata: stageMeta as Prisma.InputJsonValue } });
  };

  let tmp: string | null = null;
  let thumbTmp: string | null = null;
  let audioTmp: string | null = null;
  let mergedTmp: string | null = null;
  let extractDir: string | null = null;
  try {
    await setStage("resolving");
    if (c.kind === "invalid") throw new PermanentImportError("The link is not a valid http(s) URL.");

    // Where to fetch the bytes from, and what we learned about the source.
    let resolved: ResolvedSource;
    if (c.kind === "social" && c.platform) {
      resolved = await resolveSocial(prisma, asset.workspaceId, c, sourceUrl, deps, prev);
    } else {
      resolved = { fetchUrl: c.fetchUrl, meta: { kind: c.kind, ...(c.cloud ? { cloud: c.cloud } : {}) } };
    }
    // Show what we know (title/thumbnail) while the file downloads.
    stageMeta = { ...stageMeta, ...pickDisplay(resolved.meta) };

    // Download to a temp file (progress saved at most every 2 s), then verify what it really is.
    const knownDuration = Number(resolved.meta.durationSec);
    if (Number.isFinite(knownDuration) && knownDuration > MAX_DURATION_SEC) {
      throw new PermanentImportError(`The video is ${Math.round(knownDuration / 60)} minutes long; imports are limited to ${Math.round(MAX_DURATION_SEC / 60)} minutes.`);
    }
    if (resolved.extractor) {
      if (!deps.extract) throw new PermanentImportError("The media extractor isn't available on this worker.");
      await setStage("downloading", { progress: { bytes: 0, total: null } });
      const ac = new AbortController();
      let lastSavedX = 0;
      let pendingX: Promise<unknown> = Promise.resolve();
      const onX = (p: ExtractProgress) => {
        if (canceled) return ac.abort(); // stops yt-dlp; the job ends as canceled
        const now = Date.now();
        if (now - lastSavedX < progressIntervalMs()) return;
        lastSavedX = now;
        pendingX = pendingX
          .then(() => setStage("downloading", { progress: { bytes: p.bytes, total: p.total, speedBps: p.speedBps, etaSec: p.etaSec, part: p.part } }))
          .catch(() => { if (canceled) ac.abort(); });
      };
      const out = await deps.extract(resolved.extractor.url, resolved.extractor.preset, onX, ac.signal).catch((err) => {
        if (canceled || ac.signal.aborted) throw new CancelledImportError("Import canceled");
        throw extractorToImportError(err, stageMeta);
      });
      await pendingX;
      extractDir = out.dir;
      tmp = out.path;
      if (out.usedFallback) stageMeta = { ...stageMeta, formatFallback: true };
      await checkCanceled();
      // "MP4 up to 1080p" promises H.264: convert when the platform only had other codecs or sizes.
      if (resolved.extractor.preset === "mp4-1080" && deps.toH264) {
        const p0 = (await deps.probe?.(tmp).catch(() => null)) ?? null;
        if (p0 && (p0.videoCodec !== "h264" || (p0.height ?? 0) > 1080)) {
          await setStage("converting");
          const conv = `${tmp}.h264.mp4`;
          await deps.toH264(tmp, conv).catch((err) => {
            throw new PermanentImportError(`Couldn't convert the video to H.264 MP4 (${err instanceof Error ? err.message.slice(0, 200) : "ffmpeg failed"}).`);
          });
          tmp = conv;
          stageMeta = { ...stageMeta, converted: `${p0.videoCodec ?? "video"} → h264` };
        }
      }
    }
    // Plain download (direct links, cloud shares, official-API file URLs), through the SSRF-safe client.
    const dl = resolved.extractor ? { contentType: "video/mp4", finalUrl: undefined as string | undefined } : await (async () => {
      assertAllowedHost(resolved.fetchUrl, resolved.allowedHosts, "media file");
      tmp = join(tmpdir(), `sfimport-${randomUUID()}`);
      await setStage("downloading", { progress: { bytes: 0, total: null } });
      let lastSaved = 0;
      let pending: Promise<unknown> = Promise.resolve();
      const onProgress = (bytes: number, total: number | null) => {
        if (canceled) throw new CancelledImportError("Import canceled"); // aborts the stream
        const now = Date.now();
        if (now - lastSaved < 2000) return;
        lastSaved = now;
        pending = pending.then(() => setStage("downloading", { progress: { bytes, total } })).catch(() => undefined);
      };
      const dl = await deps.download(resolved.fetchUrl, tmp, onProgress).catch((err) => {
        if (err instanceof CancelledImportError || canceled) throw new CancelledImportError("Import canceled");
        throw explainDownloadError(err, c);
      });
      await pending;
      assertAllowedHost(dl.finalUrl, resolved.allowedHosts, "media file");
      if (resolved.audioUrl) {
        // Reddit-style DASH: audio is a separate file. Fetch it the same safe way, then merge locally.
        assertAllowedHost(resolved.audioUrl, resolved.allowedHosts, "audio track");
        audioTmp = `${tmp}.audio`;
        const adl = await deps.download(resolved.audioUrl, audioTmp, onProgress).catch((err) => {
          if (err instanceof CancelledImportError || canceled) throw new CancelledImportError("Import canceled");
          throw explainDownloadError(err, c);
        });
        assertAllowedHost(adl.finalUrl, resolved.allowedHosts, "audio track");
        if (!deps.merge) throw new PermanentImportError("ffmpeg is needed to combine this video with its audio, and it isn't available.");
        await setStage("merging");
        mergedTmp = `${tmp}.merged.mp4`;
        await deps.merge(tmp, audioTmp, mergedTmp).catch((err) => {
          throw new PermanentImportError(`Couldn't combine the video and audio tracks (${err instanceof Error ? err.message.slice(0, 200) : "ffmpeg failed"}).`);
        });
        await rm(tmp, { force: true });
        tmp = mergedTmp;
        mergedTmp = null;
        dl.contentType = "video/mp4";
      }
      return dl;
    })();
    if (!tmp) throw new Error("No file was downloaded.");
    const size = (await stat(tmp)).size;
    if (size === 0) throw new PermanentImportError("The link returned an empty file.");
    await setStage("verifying", { progress: { bytes: size, total: size } });
    const sniffed = validateMedia(await readHead(tmp, 64), dl.contentType);
    const probed = (await deps.probe?.(tmp).catch(() => null)) ?? null;
    const durationSec =
      probed?.durationSec ??
      (sniffed === "video/mp4" || sniffed === "video/quicktime" ? await mp4DurationSec(tmp).catch(() => null) : null);
    if (durationSec && durationSec > MAX_DURATION_SEC) {
      throw new PermanentImportError(`The video is ${Math.round(durationSec / 60)} minutes long; imports are limited to ${Math.round(MAX_DURATION_SEC / 60)} minutes.`);
    }
    const sha256 = await hashFile(tmp);
    const duplicateOf = await findSameFile(prisma, asset.workspaceId, asset.id, sha256);

    const ext = EXT_BY_MIME[sniffed] ?? "bin";
    const objectKey = `workspaces/${asset.workspaceId}/imports/${asset.id}.${ext}`;

    // Poster frame from our own copy of the video (not the platform's thumbnail).
    let thumbnailKey: string | null = null;
    if (sniffed.startsWith("video/") && deps.thumbnail) {
      await setStage("thumbnail");
      thumbTmp = `${tmp}.jpg`;
      if (await deps.thumbnail(tmp, thumbTmp, durationSec).catch(() => false)) {
        const thumbSize = (await stat(thumbTmp).catch(() => null))?.size ?? 0;
        if (thumbSize > 0) {
          thumbnailKey = `workspaces/${asset.workspaceId}/imports/${asset.id}.thumb.jpg`;
          await deps.upload(thumbnailKey, thumbTmp, thumbSize, "image/jpeg").catch(() => { thumbnailKey = null; });
        }
      }
    }

    console.log(`Import ${asset.id}: downloaded ${size} bytes (${sniffed}), uploading`);
    await setStage("uploading");
    await storeMedia(deps, objectKey, tmp, size, sniffed);
    console.log(`Import ${asset.id}: stored as ${objectKey}`);

    const baseName = asset.fileName.replace(/\.[a-z0-9]{2,4}$/i, "");
    await checkCanceled();
    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: {
        status: "READY",
        objectKey,
        mimeType: sniffed,
        sizeBytes: BigInt(size),
        fileName: `${baseName}.${ext}`,
        importError: null,
        metadata: {
          ...keep,
          ...resolved.meta,
          sourceUrl,
          format: ext,
          sha256,
          stage: "done",
          ...(probed?.width && probed?.height ? { width: probed.width, height: probed.height } : {}),
          ...(probed?.videoCodec ? { videoCodec: probed.videoCodec } : {}),
          ...(probed?.audioCodec ? { audioCodec: probed.audioCodec } : {}),
          ...(thumbnailKey ? { thumbnailKey } : {}),
          ...(duplicateOf ? { duplicateOf } : {}),
          ...(stageMeta.converted ? { converted: stageMeta.converted } : {}),
          ...(stageMeta.formatFallback ? { formatFallback: true } : {}),
          ...(durationSec ?? resolved.meta.durationSec ? { durationSec: durationSec ?? resolved.meta.durationSec } : {}),
        } as Prisma.InputJsonValue,
      },
    });
    return { status: "ready" };
  } catch (err) {
    if (err instanceof CancelledImportError || canceled) {
      return { status: "canceled" }; // the API already marked it; don't overwrite
    }
    if (err instanceof UnsupportedSourceError) {
      await prisma.mediaAsset.update({
        where: { id: asset.id },
        data: {
          status: "UNSUPPORTED_SOURCE",
          mimeType: "video/unknown",
          importError: err.message,
          metadata: { ...keep, needs: "original_file", ...err.meta, platform: c.platform, kind: "social", sourceUrl, stage: "done" } as Prisma.InputJsonValue,
        },
      });
      return { status: "unsupported_source" };
    }
    const message = err instanceof Error ? err.message : "Import failed";
    // Keep the asset PROCESSING while BullMQ has retries remaining. Throwing
    // lets BullMQ apply its configured exponential backoff; returning here
    // would mark the job completed and silently disable those retries.
    // A permanent failure (private link, not media, 404) isn't retried.
    if (!(err instanceof PermanentImportError) && retry.attemptsMade + 1 < retry.maxAttempts) {
      await prisma.mediaAsset.update({
        where: { id: asset.id },
        data: { status: "PROCESSING", importError: message, metadata: { ...stageMeta, stage: "waiting_retry" } as Prisma.InputJsonValue },
      });
      throw err;
    }
    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: { status: "FAILED", importError: message, metadata: { ...stageMeta, stage: "done", progress: null } as Prisma.InputJsonValue },
    });
    return { status: "failed" };
  } finally {
    // Never leave partial downloads or thumbnails behind, whatever happened.
    for (const f of [tmp, thumbTmp, audioTmp, mergedTmp]) if (f) await rm(f, { force: true });
    if (extractDir) await rm(extractDir, { recursive: true, force: true });
  }
}

/** storeMedia: upload to object storage, then confirm the stored object is complete. */
export async function storeMedia(deps: ImportDeps, objectKey: string, path: string, size: number, contentType: string): Promise<void> {
  await deps.upload(objectKey, path, size, contentType);
  await deps.verifyStored?.(objectKey, size);
}

/** Title/thumbnail/author/platform, for showing a link while it downloads. */
function pickDisplay(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ["title", "thumbnail", "author", "platform", "kind", "cloud", "authorizedVia"]) if (meta[k] != null) out[k] = meta[k];
  return out;
}

async function hashFile(path: string): Promise<string> {
  const h = createHash("sha256");
  await pipeline(createReadStream(path), h);
  return h.digest("hex");
}

/** An earlier, ready copy of the exact same bytes in this workspace (informational). */
async function findSameFile(prisma: PrismaClient, workspaceId: string, selfId: string, sha256: string) {
  try {
    const hit = await prisma.mediaAsset.findFirst({
      where: { workspaceId, status: "READY", id: { not: selfId }, metadata: { path: ["sha256"], equals: sha256 } },
      select: { id: true, fileName: true },
      orderBy: { createdAt: "asc" },
    });
    return hit ? { id: hit.id, fileName: hit.fileName } : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------ */

/**
 * Social links go through their source adapter (packages/shared/src/media-sources.ts):
 * extractMetadata → checkAccess. Only Facebook and Instagram can yield a file,
 * through the Graph API, and only where Meta authorizes it.
 */
async function resolveSocial(
  prisma: PrismaClient,
  workspaceId: string,
  _c: Classification,
  url: string,
  deps: ImportDeps,
  prev: Record<string, unknown> = {},
): Promise<ResolvedSource> {
  const ctx = await workerSourceContext(prisma, deps);
  const report = await inspectSource(url, ctx);
  const m = report.metadata;
  const display: Record<string, unknown> = {
    title: m.title, thumbnail: m.thumbnail, author: m.author, sourceMediaId: m.sourceMediaId,
    ...(m.durationSec != null ? { durationSec: m.durationSec } : {}), ...(m.definition ? { definition: m.definition } : {}),
    metadataVia: m.via, source: report.source, ...(report.resolvedFrom ? { resolvedFrom: report.resolvedFrom } : {}),
  };
  const a = report.access;
  if (a.access === "unavailable") throw new UnsupportedSourceError(a.reason, { ...display, needs: "unavailable" });
  if (a.access === "original_file" || a.access === "none") throw new UnsupportedSourceError(a.reason ?? SOCIAL_REASON.youtube, { ...display, needs: "original_file" });
  if (a.access === "extractor" && deps.extractInfo && deps.extract) {
    try {
      return await resolveWithExtractor(report.normalizedUrl, report.source, display, prev, deps);
    } catch (err) {
      // Facebook: when the extractor can't read the video, the official Graph API
      // may still return it (a Page connected to this workspace, or PPCA).
      if (report.source === "facebook" && err instanceof ExtractorError && ["permission", "unavailable", "unsupported", "format_unavailable"].includes(err.kind)) {
        try {
          return { ...(await resolveFacebook(prisma, workspaceId, report.normalizedUrl, deps, ctx.metaPageContentAccess === true, display)), allowedHosts: MEDIA_CDN_HOSTS.facebook };
        } catch (graphErr) {
          if (!(graphErr instanceof UnsupportedSourceError)) throw graphErr;
          /* report the extractor's reason, which is about the video itself */
        }
      }
      throw extractorToImportError(err, display);
    }
  }
  if (report.source === "facebook") return { ...(await resolveFacebook(prisma, workspaceId, report.normalizedUrl, deps, a.access === "page_public_content_access", display)), allowedHosts: MEDIA_CDN_HOSTS.facebook };
  if (report.source === "instagram") return { ...(await resolveInstagram(prisma, workspaceId, report.normalizedUrl, deps)), allowedHosts: MEDIA_CDN_HOSTS.instagram };
  if (a.access === "platform_api") {
    // X / Reddit: the platform's API listed the files; use the user's chosen format, else the best one.
    const wanted = typeof prev.formatId === "string" ? report.formats.find((f) => f.id === prev.formatId) : null;
    const f = wanted ?? bestFormat(report.formats) ?? report.formats[0];
    if (!f?.url) throw new UnsupportedSourceError("The platform listed no file for this post. Upload the original file instead.", { ...display, needs: "original_file" });
    return {
      fetchUrl: f.url,
      ...(f.audioUrl ? { audioUrl: f.audioUrl } : {}),
      allowedHosts: MEDIA_CDN_HOSTS[report.source],
      meta: {
        ...display, kind: "social", platform: report.source, authorizedVia: `${report.source}_api`,
        formatId: f.id, formatLabel: f.label, ...(f.audioUrl ? { audioMerged: true } : {}),
      },
    };
  }
  throw new UnsupportedSourceError("This source doesn't provide the file. Upload the original file instead.", { ...display, needs: "original_file" });
}

/** Read the video with the extractor: real metadata, format list, and the chosen preset. */
async function resolveWithExtractor(
  url: string, source: string, display: Record<string, unknown>, prev: Record<string, unknown>, deps: ImportDeps,
): Promise<ResolvedSource> {
  const info = await deps.extractInfo!(url);
  if (info.isLive) throw new ExtractorError("Live streams and upcoming premieres can't be imported until they've finished. Try again after the broadcast.", "live");
  const preset: ExtractorPreset = isExtractorPreset(prev.formatId) ? prev.formatId : "mp4-1080";
  const heights = info.formats.map((f) => f.height ?? 0);
  // A compact, de-duplicated summary of what the platform offered (shown in the UI, kept for support).
  const seen = new Set<string>();
  const offered = info.formats
    .filter((f) => f.height && f.vcodec)
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bitrateKbps ?? 0) - (a.bitrateKbps ?? 0))
    .filter((f) => { const k = `${f.height}-${(f.vcodec ?? "").split(".")[0]}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .slice(0, 12)
    .map((f) => ({ height: f.height, fps: f.fps, ext: f.ext, vcodec: (f.vcodec ?? "").split(".")[0], sizeBytes: f.sizeBytes }));
  return {
    fetchUrl: "",
    extractor: { url, preset },
    meta: {
      ...display,
      kind: "social", platform: source, authorizedVia: "extractor",
      title: info.title ?? display.title ?? null,
      author: info.author ?? display.author ?? null,
      thumbnail: info.thumbnail ?? display.thumbnail ?? null,
      ...(info.durationSec != null ? { durationSec: info.durationSec } : {}),
      sourceMediaId: info.id ?? display.sourceMediaId ?? null,
      formatId: preset,
      formatLabel: EXTRACTOR_PRESETS.find((p) => p.id === preset)?.label ?? preset,
      sourceMaxHeight: heights.length ? Math.max(...heights) : null,
      availableFormats: offered,
      extractor: "yt-dlp",
    },
  };
}

/** An extractor failure → what the import should become (status, retry or not). */
function extractorToImportError(err: unknown, display: Record<string, unknown>): Error {
  if (!(err instanceof ExtractorError)) return err instanceof Error ? err : new Error(String(err));
  switch (err.kind) {
    case "permission": return new UnsupportedSourceError(err.message, { ...display, needs: "permission" });
    case "unavailable": return new UnsupportedSourceError(err.message, { ...display, needs: "unavailable" });
    case "unsupported": return new UnsupportedSourceError(err.message, { ...display, needs: "original_file" });
    case "rate_limited":
    case "transient": return new Error(err.message); // retried with backoff
    default: return new PermanentImportError(err.message);
  }
}

/** Adapter context in the worker: settings from Admin → Integrations, SSRF-safe JSON fetch. */
async function workerSourceContext(prisma: PrismaClient, deps: ImportDeps): Promise<SourceContext> {
  const [id, secret, ytKey, ppca, xToken, rId, rSecret] = await Promise.all(
    ["META_APP_ID", "META_APP_SECRET", "YOUTUBE_API_KEY", "META_PAGE_PUBLIC_CONTENT_ACCESS", "X_BEARER_TOKEN", "REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET"].map((k) => setting(prisma, k)),
  );
  const redditHeaders = (h?: Record<string, string>) => (h?.Authorization?.startsWith("Bearer ") ? { "User-Agent": REDDIT_USER_AGENT, ...h } : h ?? {});
  return {
    fetchJson: (u, init) => deps.fetchJson(u, { headers: redditHeaders(init?.headers) }),
    ...(deps.fetchText ? { fetchText: (u: string, init?: { headers?: Record<string, string> }) => deps.fetchText!(u, { headers: redditHeaders(init?.headers) }) } : {}),
    ...(deps.resolveRedirect ? { resolveRedirect: deps.resolveRedirect } : {}),
    metaAppToken: id && secret ? `${id}|${secret}` : undefined,
    youtubeApiKey: ytKey || undefined,
    metaPageContentAccess: /^(yes|true|1)$/i.test(ppca ?? ""),
    xBearerToken: xToken || undefined,
    ...(rId && rSecret && deps.postForm ? { redditAccessToken: () => redditAppToken(rId, rSecret, deps.postForm!) } : {}),
    mediaExtractor: !!(deps.extract && deps.extractInfo),
  };
}

/** Page tokens of this workspace's connected profiles for one provider. */
async function connectedProfiles(prisma: PrismaClient, workspaceId: string, provider: "FACEBOOK" | "INSTAGRAM") {
  const profiles = await prisma.socialProfile.findMany({
    where: { socialAccount: { workspaceId, provider, status: "ACTIVE" } },
  });
  return profiles.flatMap((p) => {
    const meta = (p.metadata ?? {}) as { tokenCiphertext?: string };
    if (!meta.tokenCiphertext) return [];
    try {
      return [{ id: p.providerProfileId, name: p.name, token: decryptSecret(meta.tokenCiphertext) }];
    } catch {
      return [];
    }
  });
}

async function resolveFacebook(
  prisma: PrismaClient, workspaceId: string, url: string, deps: ImportDeps,
  publicPageAccess = false, display: Record<string, unknown> = {},
): Promise<ResolvedSource> {
  const videoId = facebookVideoId(url);
  if (!videoId) {
    throw new UnsupportedSourceError(
      "Couldn't find a video id in this link. Open the video on Facebook and copy its full facebook.com/…/videos/… address (short fb.watch links can't be read).",
    );
  }
  const pages = await connectedProfiles(prisma, workspaceId, "FACEBOOK");
  for (const page of pages) {
    try {
      const v = (await deps.graph(videoId, { fields: "source,title,description,length,picture,from{id,name}" }, page.token)) as {
        source?: string; title?: string; description?: string; length?: number; picture?: string; from?: { id: string; name: string };
      };
      if (!v.source) continue;
      return {
        fetchUrl: v.source,
        meta: {
          kind: "social", platform: "facebook", authorizedVia: `facebook_page:${page.id}`, sourceVideoId: videoId,
          title: v.title || v.description?.slice(0, 120) || null, thumbnail: v.picture ?? null,
          author: v.from?.name ?? page.name, durationSec: typeof v.length === "number" ? Math.round(v.length * 10) / 10 : undefined,
        },
      };
    } catch {
      /* not this page's video, or no permission — try the next page */
    }
  }
  // Public Page videos: only with Meta's Page Public Content Access approved for the
  // app (operator-declared), using a connected Facebook user's token. Public
  // visibility alone grants nothing; Meta decides per video whether `source` is returned.
  if (publicPageAccess) {
    const ppca = await resolveFacebookPublicPage(prisma, workspaceId, videoId, deps, display);
    if (ppca) return ppca;
  }
  throw new UnsupportedSourceError(
    pages.length
      ? "This video isn't on a Facebook Page connected to this workspace. Videos of other public Pages need Meta's Page Public Content Access for the app (META_PAGE_PUBLIC_CONTENT_ACCESS). Otherwise, upload the original file."
      : "Facebook videos can be imported only from a Page connected to this workspace. Connect the Page that owns this video (Accounts → Connect Facebook), then retry — or upload the original file.",
    { ...display, sourceVideoId: videoId, needs: pages.length ? "public_content_access" : "connected_account" },
  );
}

/**
 * Graph API read of a public Page video with Page Public Content Access. Returns
 * the file source when Meta provides it; throws a precise UnsupportedSourceError
 * when Meta refuses (permission), says the video is gone, or returns no file.
 * Returns null when no connected Facebook user token exists to make the call.
 */
async function resolveFacebookPublicPage(
  prisma: PrismaClient, workspaceId: string, videoId: string, deps: ImportDeps, display: Record<string, unknown>,
): Promise<ResolvedSource | null> {
  let tokens: string[] = [];
  try {
    const accounts = await prisma.socialAccount.findMany({
      where: { workspaceId, provider: "FACEBOOK", status: "ACTIVE", tokenCiphertext: { not: null } },
      select: { tokenCiphertext: true },
    });
    tokens = accounts.flatMap((a) => { try { return a.tokenCiphertext ? [decryptSecret(a.tokenCiphertext)] : []; } catch { return []; } });
  } catch {
    tokens = [];
  }
  if (!tokens.length) {
    throw new UnsupportedSourceError(
      "Public Page videos are read with a connected Facebook account's permission. Connect Facebook in Accounts, then retry — or upload the original file.",
      { ...display, sourceVideoId: videoId, needs: "connected_account" },
    );
  }
  const errors: { code?: number; subcode?: number; message?: string }[] = [];
  for (const token of tokens) {
    try {
      const v = (await deps.graph(videoId, { fields: "source,title,description,length,picture,permalink_url,from{id,name}" }, token)) as {
        source?: string; title?: string; description?: string; length?: number; picture?: string; permalink_url?: string; from?: { id: string; name: string };
      };
      if (!v.source) {
        throw new UnsupportedSourceError(
          "Meta returned this video's details but not its file, so it can't be imported. Upload the original file instead.",
          { ...display, sourceVideoId: videoId, author: v.from?.name ?? display.author ?? null, needs: "original_file" },
        );
      }
      return {
        fetchUrl: v.source,
        meta: {
          kind: "social", platform: "facebook", authorizedVia: "page_public_content_access", sourceVideoId: videoId,
          title: v.title || v.description?.slice(0, 120) || (display.title as string | null) || null, thumbnail: v.picture ?? display.thumbnail ?? null,
          author: v.from?.name ?? display.author ?? null, publicPageId: v.from?.id ?? null,
          durationSec: typeof v.length === "number" ? Math.round(v.length * 10) / 10 : undefined,
        },
      };
    } catch (err) {
      if (err instanceof UnsupportedSourceError) throw err;
      errors.push(err as { code?: number; subcode?: number; message?: string });
    }
  }
  const lastErr = errors.at(-1) ?? null;
  if (lastErr?.code === 100 && (lastErr.subcode === 33 || /does not exist/i.test(lastErr.message ?? ""))) {
    throw new UnsupportedSourceError("Facebook says this video doesn't exist, isn't public, or can't be read by this app.", { ...display, sourceVideoId: videoId, needs: "unavailable" });
  }
  if (lastErr?.code === 10 || lastErr?.code === 200 || lastErr?.code === 190 || lastErr?.code === 4) {
    throw new UnsupportedSourceError(
      `Meta refused access to this public video (${lastErr.message ?? `code ${lastErr.code}`}). Check that Page Public Content Access is approved for the app and the Facebook connection is current, or upload the original file.`,
      { ...display, sourceVideoId: videoId, needs: "permission" },
    );
  }
  return null; // unknown/transient: fall through to the standard message
}

async function resolveInstagram(prisma: PrismaClient, workspaceId: string, url: string, deps: ImportDeps): Promise<ResolvedSource> {
  const shortcode = instagramShortcode(url);
  if (!shortcode) {
    throw new UnsupportedSourceError("Couldn't read this Instagram link. Copy the post or reel link (instagram.com/reel/… or /p/…).");
  }
  const accounts = await connectedProfiles(prisma, workspaceId, "INSTAGRAM");
  type IgMedia = { id: string; shortcode?: string; permalink?: string; media_type?: string; media_url?: string; thumbnail_url?: string; caption?: string };
  for (const ig of accounts) {
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      let body: { data?: IgMedia[]; paging?: { cursors?: { after?: string }; next?: string } };
      try {
        body = (await deps.graph(`${ig.id}/media`, {
          fields: "id,shortcode,permalink,media_type,media_url,thumbnail_url,caption",
          limit: "50",
          ...(after ? { after } : {}),
        }, ig.token)) as typeof body;
      } catch {
        break; // token/permission problem for this account — try the next one
      }
      const hit = (body.data ?? []).find((m) => m.shortcode === shortcode || (m.permalink ?? "").includes(`/${shortcode}`));
      if (hit) {
        if (!hit.media_url) {
          throw new UnsupportedSourceError("Instagram didn't return a file for this post (it may contain copyrighted audio). Upload the original file instead.");
        }
        if (hit.media_type === "CAROUSEL_ALBUM") {
          throw new UnsupportedSourceError("This Instagram post is a carousel album. Open the single reel or video link instead.");
        }
        return {
          fetchUrl: hit.media_url,
          meta: {
            kind: "social", platform: "instagram", authorizedVia: `instagram_account:${ig.id}`, sourceMediaId: hit.id,
            title: hit.caption?.split("\n")[0]?.slice(0, 120) || null, thumbnail: hit.thumbnail_url ?? null, author: ig.name,
          },
        };
      }
      after = body.paging?.next ? body.paging?.cursors?.after : undefined;
      if (!after) break;
    }
  }
  throw new UnsupportedSourceError(
    accounts.length
      ? "This post isn't from an Instagram account connected to this workspace (only its own recent media can be fetched). Upload the original file instead."
      : "Instagram videos can be imported only from an Instagram account connected to this workspace. Connect the professional account that posted this (Accounts → Connect Facebook, with its linked Instagram account), then retry — or upload the original file.",
    { shortcode, needs: accounts.length ? "original_file" : "connected_account" },
  );
}

async function readHead(path: string, n: number): Promise<Buffer> {
  const fh = await openFile(path, "r");
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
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