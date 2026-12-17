/**
 * Source adapters for link imports. Each adapter declares what its platform
 * really allows (metadata source, how — if at all — the original file can be
 * obtained) and implements the steps that don't need the database:
 *
 *   detectSource()     → does this adapter handle the URL?
 *   extractMetadata()  → title, author, thumbnail, duration, availability
 *   checkAccess()      → how the original file can be obtained, or why not
 *
 * resolveAuthorizedMedia() (needs connected-account tokens), importMedia(),
 * validateMedia() and storeMedia() are the worker's pipeline steps
 * (apps/worker/src/processors/import.processor.ts). Network calls go through
 * the injected ctx.fetchJson so the API and the worker can each use their own
 * client (the worker's is SSRF-hardened). Adapters only call fixed provider
 * endpoints; the user's URL is passed as a parameter, never fetched here.
 *
 * Nothing here downloads media from a platform that doesn't provide it through
 * an official API, and nothing treats a thumbnail, embed or page URL as a file.
 */
import {
  classifyUrl,
  facebookVideoId,
  instagramShortcode,
  normalizeImportUrl,
  oembedEndpoint,
  parseHttpUrl,
  parseOembed,
  tiktokVideoId,
  youtubeVideoId,
  type Classification,
} from "./url-import";

export type SourceId =
  | "youtube" | "tiktok" | "facebook" | "instagram" | "threads" | "capcut"
  | "google_drive" | "dropbox" | "onedrive" | "s3" | "cloudinary" | "direct" | "generic";

/** How the original file can be obtained, as the platform actually allows. */
export type OriginalFileAccess =
  | "direct" // the URL is the file (direct link, public cloud share)
  | "connected_account" // official API, for content owned by an account connected to this workspace
  | "page_public_content_access" // Graph API for public Page videos, only with Meta's PPCA feature approved
  | "none"; // no official API provides the file

export interface SourceCapabilities {
  /** Where metadata comes from: public oEmbed, an official data API (needs a key), or nothing. */
  metadata: ("oembed" | "data_api" | "graph_oembed" | "file_name")[];
  originalFile: OriginalFileAccess[];
  /** Plain-language reason when no automatic file access exists. */
  noFileReason?: string;
}

export interface SourceMetadata {
  title: string | null;
  author: string | null; // channel / Page / account name
  thumbnail: string | null; // https only
  durationSec: number | null;
  definition: "hd" | "sd" | null; // YouTube Data API reports only hd/sd, not pixels
  sourceMediaId: string | null;
  /** false = the platform says it's gone or not public; null = unknown. */
  available: boolean | null;
  via: "oembed" | "data_api" | "graph_oembed" | "url" | null;
}

export type AccessDecision =
  | { access: "download"; reason: null }
  | { access: "connected_account" | "page_public_content_access"; reason: string | null }
  | { access: "original_file"; reason: string }
  | { access: "unavailable"; reason: string }
  | { access: "none"; reason: string };

export interface SourceContext {
  fetchJson(url: string): Promise<unknown>;
  youtubeApiKey?: string;
  /** "APP_ID|APP_SECRET"; Meta oEmbed also needs the app's oEmbed Read feature. */
  metaAppToken?: string;
  /** Operator declares that Meta approved Page Public Content Access for the app. */
  metaPageContentAccess?: boolean;
}

export interface MediaSourceAdapter {
  id: SourceId;
  label: string;
  capabilities: SourceCapabilities;
  detectSource(c: Classification): boolean;
  extractMetadata(url: string, ctx: SourceContext): Promise<SourceMetadata>;
  checkAccess(url: string, meta: SourceMetadata | null, ctx: Omit<SourceContext, "fetchJson">): AccessDecision;
}

const EMPTY: SourceMetadata = { title: null, author: null, thumbnail: null, durationSec: null, definition: null, sourceMediaId: null, available: null, via: null };

/** Error carrying an HTTP status, so "not found" can be told apart from "couldn't check". */
export class SourceHttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** ISO 8601 duration (PT1H2M3S, P1DT2H, P0D) → seconds; null when absent or malformed. */
export function parseIsoDuration(iso: unknown): number | null {
  if (typeof iso !== "string") return null;
  const m = iso.match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/);
  if (!m || iso === "P" || iso === "PT") return null;
  const [, d, h, min, s] = m;
  return Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + Number(s ?? 0);
}

async function oembedMeta(platform: "youtube" | "tiktok" | "facebook" | "instagram", url: string, ctx: SourceContext, id: string | null): Promise<SourceMetadata> {
  const oe = oembedEndpoint(platform, url, ctx.metaAppToken);
  if (!oe || oe.needsToken) return { ...EMPTY, sourceMediaId: id };
  try {
    const p = parseOembed(await ctx.fetchJson(oe.endpoint));
    return { ...EMPTY, ...p, sourceMediaId: id, available: true, via: platform === "facebook" || platform === "instagram" ? "graph_oembed" : "oembed" };
  } catch (err) {
    // 404 from YouTube/TikTok oEmbed: the video doesn't exist or isn't public.
    const e = err as { status?: number; httpStatus?: number };
    const status = e?.status ?? e?.httpStatus;
    return { ...EMPTY, sourceMediaId: id, available: status === 404 ? false : null };
  }
}

const NO_FILE = {
  youtube: "YouTube's API doesn't provide video files (the Data API returns metadata only). If it's your video, download it in YouTube Studio and upload the file, or share it from Google Drive/Dropbox.",
  tiktok: "TikTok's APIs don't provide video files. Upload the original file instead.",
  threads: "Threads accounts can't be connected to adstools, and no API provides the file. Upload the original file instead.",
  capcut: "CapCut has no public API for exporting videos. Export the video from CapCut and upload the file here.",
} as const;

export const SOURCE_ADAPTERS: MediaSourceAdapter[] = [
  {
    id: "youtube",
    label: "YouTube",
    capabilities: { metadata: ["data_api", "oembed"], originalFile: ["none"], noFileReason: NO_FILE.youtube },
    detectSource: (c) => c.platform === "youtube",
    async extractMetadata(url, ctx) {
      const id = youtubeVideoId(url);
      if (id && ctx.youtubeApiKey) {
        try {
          const u = `https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails,status&id=${encodeURIComponent(id)}&key=${encodeURIComponent(ctx.youtubeApiKey)}`;
          const body = (await ctx.fetchJson(u)) as {
            items?: { snippet?: { title?: string; channelTitle?: string; thumbnails?: Record<string, { url?: string }> }; contentDetails?: { duration?: string; definition?: string }; status?: { privacyStatus?: string } }[];
          };
          const v = body.items?.[0];
          if (!v) return { ...EMPTY, sourceMediaId: id, available: false, via: "data_api" };
          const t = v.snippet?.thumbnails ?? {};
          const thumb = (t.maxres ?? t.high ?? t.medium ?? t.default)?.url ?? null;
          return {
            title: v.snippet?.title ?? null,
            author: v.snippet?.channelTitle ?? null,
            thumbnail: thumb && thumb.startsWith("https://") ? thumb : null,
            durationSec: parseIsoDuration(v.contentDetails?.duration),
            definition: v.contentDetails?.definition === "hd" ? "hd" : v.contentDetails?.definition === "sd" ? "sd" : null,
            sourceMediaId: id,
            available: true,
            via: "data_api",
          };
        } catch {
          /* key invalid / quota: fall back to oEmbed */
        }
      }
      return oembedMeta("youtube", url, ctx, id);
    },
    checkAccess: (_url, meta) =>
      meta?.available === false
        ? { access: "unavailable", reason: "YouTube says this video doesn't exist or isn't public (private, removed, or a wrong link)." }
        : { access: "original_file", reason: NO_FILE.youtube },
  },
  {
    id: "tiktok",
    label: "TikTok",
    capabilities: { metadata: ["oembed"], originalFile: ["none"], noFileReason: NO_FILE.tiktok },
    detectSource: (c) => c.platform === "tiktok",
    extractMetadata: (url, ctx) => oembedMeta("tiktok", url, ctx, tiktokVideoId(url)),
    checkAccess: (_url, meta) =>
      meta?.available === false
        ? { access: "unavailable", reason: "TikTok says this video doesn't exist or isn't public." }
        : { access: "original_file", reason: NO_FILE.tiktok },
  },
  {
    id: "facebook",
    label: "Facebook",
    capabilities: { metadata: ["graph_oembed"], originalFile: ["connected_account", "page_public_content_access"] },
    detectSource: (c) => c.platform === "facebook",
    extractMetadata: (url, ctx) => oembedMeta("facebook", url, ctx, facebookVideoId(url)),
    checkAccess: (url, meta, ctx) => {
      if (!facebookVideoId(url)) {
        return { access: "original_file", reason: "Couldn't find a video id in this link. Open the video on Facebook and copy its full facebook.com/…/videos/… address (short fb.watch links can't be read)." };
      }
      if (meta?.available === false) return { access: "unavailable", reason: "Facebook says this video doesn't exist or isn't public." };
      return ctx.metaPageContentAccess
        ? { access: "page_public_content_access", reason: null }
        : { access: "connected_account", reason: "Imported only if the video is on a Facebook Page connected to this workspace." };
    },
  },
  {
    id: "instagram",
    label: "Instagram",
    capabilities: { metadata: ["graph_oembed"], originalFile: ["connected_account"] },
    detectSource: (c) => c.platform === "instagram",
    extractMetadata: (url, ctx) => oembedMeta("instagram", url, ctx, instagramShortcode(url)),
    checkAccess: (url, meta) => {
      if (!instagramShortcode(url)) return { access: "original_file", reason: "Couldn't read this Instagram link. Copy the post or reel link (instagram.com/reel/… or /p/…)." };
      if (meta?.available === false) return { access: "unavailable", reason: "Instagram says this post doesn't exist or isn't public." };
      return { access: "connected_account", reason: "Imported only if the post belongs to an Instagram professional account connected to this workspace." };
    },
  },
  ...(["threads", "capcut"] as const).map((id): MediaSourceAdapter => ({
    id,
    label: id === "threads" ? "Threads" : "CapCut",
    capabilities: { metadata: [], originalFile: ["none"], noFileReason: NO_FILE[id] },
    detectSource: (c) => c.platform === id,
    extractMetadata: async () => ({ ...EMPTY }),
    checkAccess: () => ({ access: "original_file", reason: NO_FILE[id] }),
  })),
  ...(["google_drive", "dropbox", "onedrive", "s3", "cloudinary"] as const).map((id): MediaSourceAdapter => ({
    id,
    label: id === "google_drive" ? "Google Drive" : id === "onedrive" ? "OneDrive" : id === "s3" ? "S3" : id[0]!.toUpperCase() + id.slice(1),
    capabilities: { metadata: ["file_name"], originalFile: ["direct"] },
    detectSource: (c) => c.cloud === id,
    extractMetadata: async (url) => ({ ...EMPTY, title: fileNameOf(url), via: "url" }),
    checkAccess: () => ({ access: "download", reason: null }),
  })),
  {
    id: "direct",
    label: "Direct link",
    capabilities: { metadata: ["file_name"], originalFile: ["direct"] },
    detectSource: (c) => c.kind === "direct" || c.kind === "generic",
    extractMetadata: async (url) => ({ ...EMPTY, title: fileNameOf(url), via: "url" }),
    checkAccess: () => ({ access: "download", reason: null }),
  },
];

function fileNameOf(url: string): string | null {
  const u = parseHttpUrl(url);
  if (!u) return null;
  try {
    const last = decodeURIComponent(u.pathname.split("/").filter(Boolean).pop() ?? "");
    return /\.[a-z0-9]{2,5}$/i.test(last) ? last.slice(0, 200) : null;
  } catch {
    return null;
  }
}

/** The adapter for a URL, or null for an invalid link. */
export function adapterFor(c: Classification): MediaSourceAdapter | null {
  if (c.kind === "invalid") return null;
  return SOURCE_ADAPTERS.find((a) => a.detectSource(c)) ?? null;
}

export interface SourceReport {
  normalizedUrl: string;
  classification: Classification;
  source: SourceId;
  sourceLabel: string;
  capabilities: SourceCapabilities;
  metadata: SourceMetadata;
  access: AccessDecision;
}

/** detectSource → extractMetadata → checkAccess for one link. Throws only for an invalid link. */
export async function inspectSource(rawUrl: string, ctx: SourceContext): Promise<SourceReport> {
  const normalizedUrl = normalizeImportUrl(rawUrl);
  if (!normalizedUrl) throw new Error("Not a valid http(s) link.");
  const c = classifyUrl(normalizedUrl);
  const adapter = adapterFor(c);
  if (!adapter) throw new Error("Not a valid http(s) link.");
  const metadata = await adapter.extractMetadata(normalizedUrl, ctx).catch(() => ({ ...EMPTY }));
  return {
    normalizedUrl,
    classification: c,
    source: adapter.id,
    sourceLabel: adapter.label,
    capabilities: adapter.capabilities,
    metadata,
    access: adapter.checkAccess(normalizedUrl, metadata, ctx),
  };
}

/** Every adapter's declared capabilities (for docs / an admin view). */
export function sourceCapabilityTable() {
  return SOURCE_ADAPTERS.map((a) => ({ source: a.id, label: a.label, ...a.capabilities }));
}

