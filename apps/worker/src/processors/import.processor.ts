import { createReadStream, createWriteStream } from "node:fs";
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
  oembedEndpoint,
  presign,
  s3ConfigFromEnv,
  sniffMediaType,
  SOCIAL_REASON,
  type Classification,
} from "@socialflow/shared";
import { safeDownload, safeFetchJson } from "../net/safe-fetch";
import { mp4DurationSec } from "../media-probe";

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

/** Thrown when the platform gives no authorized access; becomes UNSUPPORTED_SOURCE. */
export class UnsupportedSourceError extends Error {
  constructor(message: string, readonly meta: Record<string, unknown> = {}) {
    super(message);
  }
}

/** Side effects, injectable for tests. */
export interface ImportDeps {
  /** Download `url` to `path`; returns the server's content type. */
  download(url: string, path: string): Promise<{ contentType: string }>;
  /** Upload the file at `path` to object storage under `objectKey`. */
  upload(objectKey: string, path: string, size: number, contentType: string): Promise<void>;
  /** GET a Graph API path with a token. */
  graph(path: string, params: Record<string, string>, token: string): Promise<unknown>;
  /** Public JSON (oEmbed metadata). */
  fetchJson(url: string): Promise<unknown>;
}

export const defaultImportDeps: ImportDeps = {
  async download(url, path) {
    const r = await safeDownload(url, createWriteStream(path), { allowedTypePrefixes: ALLOWED_PREFIXES });
    return { contentType: r.contentType };
  },
  async upload(objectKey, path, size, contentType) {
    await putFile(new URL(presign(s3ConfigFromEnv(), "PUT", objectKey, 900)), path, size, contentType);
  },
  async graph(path, params, token) {
    const u = new URL(`${GRAPH()}/${path.replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    if (!res.ok || !body || body.error) throw new Error(body?.error?.message ?? `Graph API HTTP ${res.status}`);
    return body;
  },
  fetchJson: (url) => safeFetchJson(url),
};

type ResolvedSource = {
  fetchUrl: string;
  meta: Record<string, unknown>;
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

  let tmp: string | null = null;
  try {
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { status: "PROCESSING" } });
    if (c.kind === "invalid") throw new Error("The link is not a valid http(s) URL.");

    // Where to fetch the bytes from, and what we learned about the source.
    let resolved: ResolvedSource;
    if (c.kind === "social" && c.platform) {
      resolved = await resolveSocial(prisma, asset.workspaceId, c, sourceUrl, deps);
    } else {
      resolved = { fetchUrl: c.fetchUrl, meta: { kind: c.kind, ...(c.cloud ? { cloud: c.cloud } : {}) } };
    }

    // Download to a temp file, then verify what it really is.
    tmp = join(tmpdir(), `sfimport-${randomUUID()}`);
    const dl = await deps.download(resolved.fetchUrl, tmp);
    const size = (await stat(tmp)).size;
    if (size === 0) throw new Error("The link returned an empty file.");
    const head = await readHead(tmp, 64);
    const sniffed = sniffMediaType(head);
    if (!sniffed) {
      throw new Error(`This isn't a video or image file (the server sent ${dl.contentType || "an unknown type"}).`);
    }
    const claimed = dl.contentType.split(";")[0]!.trim().toLowerCase();
    if ((claimed.startsWith("video/") || claimed.startsWith("image/")) && claimed.split("/")[0] !== sniffed.split("/")[0]) {
      throw new Error(`The file content (${sniffed}) doesn't match what the server claimed (${claimed}).`);
    }
    const durationSec =
      sniffed === "video/mp4" || sniffed === "video/quicktime"
        ? await mp4DurationSec(tmp).catch(() => null)
        : null;

    const ext = EXT_BY_MIME[sniffed] ?? "bin";
    const objectKey = `workspaces/${asset.workspaceId}/imports/${asset.id}.${ext}`;
    console.log(`Import ${asset.id}: downloaded ${size} bytes (${sniffed}), uploading`);
    await deps.upload(objectKey, tmp, size, sniffed);
    console.log(`Import ${asset.id}: stored as ${objectKey}`);

    const baseName = asset.fileName.replace(/\.[a-z0-9]{2,4}$/i, "");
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
          ...resolved.meta,
          sourceUrl,
          format: ext,
          ...(durationSec ?? resolved.meta.durationSec ? { durationSec: durationSec ?? resolved.meta.durationSec } : {}),
        } as Prisma.InputJsonValue,
      },
    });
    return { status: "ready" };
  } catch (err) {
    if (err instanceof UnsupportedSourceError) {      await prisma.mediaAsset.update({
        where: { id: asset.id },
        data: {
          status: "UNSUPPORTED_SOURCE",
          mimeType: "video/unknown",
          importError: err.message,
          metadata: { ...err.meta, platform: c.platform, kind: "social", sourceUrl } as Prisma.InputJsonValue,
        },
      });
      return { status: "unsupported_source" };
    }
    const message = err instanceof Error ? err.message : "Import failed";
    // Keep the asset PROCESSING while BullMQ has retries remaining. Throwing
    // lets BullMQ apply its configured exponential backoff; returning here
    // would mark the job completed and silently disable those retries.
    if (retry.attemptsMade + 1 < retry.maxAttempts) {
      await prisma.mediaAsset.update({
        where: { id: asset.id },
        data: { status: "PROCESSING", importError: message },
      });
      throw err;
    }
    await prisma.mediaAsset.update({
      where: { id: asset.id },
      data: { status: "FAILED", importError: message },
    });
    return { status: "failed" };
  } finally {
    if (tmp) await rm(tmp, { force: true });
  }
}

/* ------------------------------------------------------------------------ */

async function resolveSocial(
  prisma: PrismaClient,
  workspaceId: string,
  c: Classification,
  url: string,
  deps: ImportDeps,
): Promise<ResolvedSource> {
  const platform = c.platform!;
  if (platform === "facebook") return resolveFacebook(prisma, workspaceId, url, deps);
  if (platform === "instagram") return resolveInstagram(prisma, workspaceId, url, deps);
  throw new UnsupportedSourceError(SOCIAL_REASON[platform], await publicMeta(c, url, deps));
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

async function resolveFacebook(prisma: PrismaClient, workspaceId: string, url: string, deps: ImportDeps): Promise<ResolvedSource> {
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
  throw new UnsupportedSourceError(
    pages.length
      ? "This video isn't on a Facebook Page connected to this workspace, so it can't be fetched. Upload the original file instead."
      : SOCIAL_REASON.facebook,
    { sourceVideoId: videoId },
  );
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
      : SOCIAL_REASON.instagram,
    { shortcode },
  );
}

/** Title/thumbnail from public oEmbed, where the platform offers it token-free. */
async function publicMeta(c: Classification, url: string, deps: ImportDeps): Promise<Record<string, unknown>> {
  const oe = c.platform ? oembedEndpoint(c.platform, url) : null;
  if (!oe || oe.needsToken) return {};
  try {
    const json = (await deps.fetchJson(oe.endpoint)) as Record<string, unknown>;
    return { title: json.title ?? null, thumbnail: json.thumbnail_url ?? null, author: json.author_name ?? null };
  } catch {
    return {};
  }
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