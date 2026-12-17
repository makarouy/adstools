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
  acceptShortLinkTarget,
  isShortLink,
  normalizeImportUrl,
  oembedEndpoint,
  parseHttpUrl,
  parseOembed,
  redditPostId,
  tiktokVideoId,
  xPostId,
  youtubeVideoId,
  type Classification,
} from "./url-import";

export type SourceId =
  | "youtube" | "tiktok" | "facebook" | "instagram" | "threads" | "capcut" | "x" | "reddit" | "pinterest"
  | "google_drive" | "dropbox" | "onedrive" | "s3" | "cloudinary" | "direct" | "generic";

/** How the original file can be obtained, as the platform actually allows. */
export type OriginalFileAccess =
  | "direct" // the URL is the file (direct link, public cloud share)
  | "connected_account" // official API, for content owned by an account connected to this workspace
  | "page_public_content_access" // Graph API for public Page videos, only with Meta's PPCA feature approved
  | "platform_api" // the platform's official API returns media URLs with an app credential (X, Reddit)
  | "extractor" // the worker's media extractor (yt-dlp) reads the public video page (YouTube, Facebook)
  | "none"; // no official API provides the file

/** One retrievable rendition, as the platform's API lists it. Only formats that can actually be fetched are listed. */
export interface MediaFormat {
  id: string;
  label: string; // e.g. "1080p (Full HD)"
  ext: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  fps: number | null;
  bitrate: number | null;
  sizeBytes: number | null; // exact, when the API states it
  estimatedSizeBytes: number | null; // bitrate × duration, when only those are known
  hasVideo: boolean;
  hasAudio: boolean;
  /** Internal: where the worker fetches it (never sent to browsers). */
  url?: string;
  /** Internal: separate audio stream to merge (Reddit DASH). */
  audioUrl?: string;
}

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
  via: "oembed" | "data_api" | "graph_oembed" | "platform_api" | "url" | null;
  /** Retrievable formats when the platform's API lists them (X variants, Reddit DASH); null = not listed. */
  formats?: MediaFormat[] | null;
  /** Internal: a Reddit DASH manifest URL from the API, read by getAvailableFormats. */
  dashUrl?: string | null;
  hasAudio?: boolean | null;
}

export type AccessDecision =
  | { access: "download"; reason: null }
  | { access: "connected_account" | "page_public_content_access" | "platform_api" | "extractor"; reason: string | null }
  | { access: "original_file"; reason: string }
  | { access: "unavailable"; reason: string }
  | { access: "none"; reason: string };

export interface SourceContext {
  fetchJson(url: string, init?: { headers?: Record<string, string> }): Promise<unknown>;
  /** Text responses (Reddit's DASH manifest). Optional: without it formats fall back to the API's fallback URL. */
  fetchText?(url: string, init?: { headers?: Record<string, string> }): Promise<string>;
  /** Read ONE redirect Location of a short link (no body fetched). Optional. */
  resolveRedirect?(url: string): Promise<string | null>;
  /** X API v2 app bearer token. */
  xBearerToken?: string;
  /** Reddit app-only OAuth token (client credentials), obtained by the caller. */
  redditAccessToken?: () => Promise<string | null>;
  youtubeApiKey?: string;
  /** "APP_ID|APP_SECRET"; Meta oEmbed also needs the app's oEmbed Read feature. */
  metaAppToken?: string;
  /** Operator declares that Meta approved Page Public Content Access for the app. */
  metaPageContentAccess?: boolean;
  /** The worker's yt-dlp extractor handles public YouTube and Facebook video links. */
  mediaExtractor?: boolean;
}

/**
 * Output presets of the media extractor (yt-dlp + ffmpeg). The exact stream
 * list is only known once the worker reads the video, so the choice offered
 * up front is a preset; the worker records the formats it actually saw.
 */
export const EXTRACTOR_PRESETS: MediaFormat[] = [
  { id: "mp4-1080", label: "MP4 up to 1080p (H.264)", ext: "mp4", mimeType: "video/mp4", width: null, height: 1080, fps: null, bitrate: null, sizeBytes: null, estimatedSizeBytes: null, hasVideo: true, hasAudio: true },
  { id: "best", label: "Best quality (MP4)", ext: "mp4", mimeType: "video/mp4", width: null, height: null, fps: null, bitrate: null, sizeBytes: null, estimatedSizeBytes: null, hasVideo: true, hasAudio: true },
];
export type ExtractorPreset = "mp4-1080" | "best";
export const isExtractorPreset = (v: unknown): v is ExtractorPreset => v === "mp4-1080" || v === "best";

/** Facebook links the extractor can read: videos, reels, watch and share links. */
export function facebookVideoLink(url: string): boolean {
  if (facebookVideoId(url)) return true;
  try {
    const u = new URL(url);
    return u.hostname === "fb.watch" || /^\/(reel|reels|watch|share\/[vr]|[^/]+\/videos)\b/.test(u.pathname);
  } catch {
    return false;
  }
}

export interface MediaSourceAdapter {
  id: SourceId;
  label: string;
  capabilities: SourceCapabilities;
  detectSource(c: Classification): boolean;
  extractMetadata(url: string, ctx: SourceContext): Promise<SourceMetadata>;
  checkAccess(url: string, meta: SourceMetadata | null, ctx: Omit<SourceContext, "fetchJson">): AccessDecision;
  /** Retrievable formats. Default: none listed (one original file, or none at all). */
  getAvailableFormats?(url: string, meta: SourceMetadata, ctx: SourceContext): Promise<MediaFormat[]>;
}

const EMPTY: SourceMetadata = { title: null, author: null, thumbnail: null, durationSec: null, definition: null, sourceMediaId: null, available: null, via: null, formats: null };

/** "1080p (Full HD)", "720p (HD)", "480p (SD)". */
export function qualityLabel(height: number | null): string {
  if (!height) return "Original";
  return `${height}p (${height >= 1080 ? "Full HD" : height >= 720 ? "HD" : "SD"})`;
}

/** Pick the format to use when the user doesn't choose: the best MP4 with video, up to 1080p (what publishing targets accept). */
export function bestFormat(formats: MediaFormat[]): MediaFormat | null {
  const ok = formats.filter((f) => f.hasVideo && f.mimeType === "video/mp4");
  const pool = ok.length ? ok : formats.filter((f) => f.hasVideo);
  const capped = pool.filter((f) => !f.height || f.height <= 1080);
  const list = capped.length ? capped : pool;
  return [...list].sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.bitrate ?? 0) - (a.bitrate ?? 0))[0] ?? null;
}

/**
 * Representations of an MPEG-DASH manifest (Reddit's dash_url). Video and
 * audio are separate; BaseURL is resolved against the manifest URL.
 */
export function parseDashManifest(xml: string, manifestUrl: string): { video: MediaFormat[]; audio: { url: string; bitrate: number | null }[] } {
  const video: MediaFormat[] = [];
  const audio: { url: string; bitrate: number | null }[] = [];
  const sets = xml.split(/<AdaptationSet\b/i).slice(1);
  for (const set of sets) {
    const setHead = set.slice(0, set.indexOf(">") + 1);
    const setType = /contentType="(\w+)"/i.exec(setHead)?.[1] ?? /mimeType="(\w+)\//i.exec(setHead)?.[1] ?? "";
    for (const rep of set.split(/<Representation\b/i).slice(1)) {
      const head = rep.slice(0, rep.indexOf(">") + 1);
      const attr = (n: string) => new RegExp(`\\b${n}="([^"]*)"`, "i").exec(head)?.[1] ?? null;
      const base = /<BaseURL>([^<]+)<\/BaseURL>/i.exec(rep)?.[1]?.trim();
      if (!base) continue;
      let url: string;
      try { url = new URL(base, manifestUrl).toString(); } catch { continue; }
      if (!url.startsWith("https://")) continue;
      const mime = attr("mimeType") ?? "";
      const isAudio = setType.toLowerCase() === "audio" || mime.startsWith("audio/") || attr("audioSamplingRate") !== null && !attr("height");
      const bitrate = attr("bandwidth") ? Number(attr("bandwidth")) : null;
      if (isAudio) { audio.push({ url, bitrate }); continue; }
      const height = attr("height") ? Number(attr("height")) : null;
      const fpsRaw = attr("frameRate");
      const fps = fpsRaw ? (fpsRaw.includes("/") ? Number(fpsRaw.split("/")[0]) / Number(fpsRaw.split("/")[1]) : Number(fpsRaw)) : null;
      video.push({
        id: `dash-${height ?? "v"}-${bitrate ?? 0}`, label: qualityLabel(height), ext: "mp4", mimeType: "video/mp4",
        width: attr("width") ? Number(attr("width")) : null, height, fps: fps && Number.isFinite(fps) ? Math.round(fps * 100) / 100 : null,
        bitrate, sizeBytes: null, estimatedSizeBytes: null, hasVideo: true, hasAudio: false, url,
      });
    }
  }
  return { video, audio };
}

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
    capabilities: { metadata: ["data_api", "oembed"], originalFile: ["extractor"], noFileReason: NO_FILE.youtube },
    detectSource: (c) => c.platform === "youtube",
    getAvailableFormats: async () => EXTRACTOR_PRESETS,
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
    checkAccess: (url, meta, ctx) =>
      meta?.available === false
        ? { access: "unavailable", reason: "YouTube says this video doesn't exist or isn't public (private, removed, or a wrong link)." }
        : ctx.mediaExtractor && youtubeVideoId(url)
          ? { access: "extractor", reason: null }
          : { access: "original_file", reason: ctx.mediaExtractor ? "Paste the link of a single video (youtube.com/watch?v=…, youtu.be/…, or /shorts/…)." : NO_FILE.youtube },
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
    capabilities: { metadata: ["graph_oembed"], originalFile: ["extractor", "connected_account", "page_public_content_access"] },
    detectSource: (c) => c.platform === "facebook",
    extractMetadata: (url, ctx) => oembedMeta("facebook", url, ctx, facebookVideoId(url)),
    getAvailableFormats: async (_url, _meta, ctx) => (ctx.mediaExtractor ? EXTRACTOR_PRESETS : []),
    checkAccess: (url, meta, ctx) => {
      if (ctx.mediaExtractor && facebookVideoLink(url)) {
        if (meta?.available === false) return { access: "unavailable", reason: "Facebook says this video doesn't exist or isn't public." };
        return { access: "extractor", reason: null };
      }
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
  {
    id: "x",
    label: "X",
    capabilities: { metadata: ["data_api"], originalFile: ["platform_api"], noFileReason: "Needs an X API bearer token (Admin → Integrations)." },
    detectSource: (c) => c.platform === "x",
    async extractMetadata(url, ctx) {
      const id = xPostId(url);
      if (!id || !ctx.xBearerToken) return { ...EMPTY, sourceMediaId: id };
      const u = `https://api.x.com/2/tweets/${id}?expansions=attachments.media_keys,author_id&media.fields=type,url,variants,duration_ms,width,height,preview_image_url&user.fields=name,username&tweet.fields=text`;
      try {
        const body = (await ctx.fetchJson(u, { headers: { Authorization: `Bearer ${ctx.xBearerToken}` } })) as {
          data?: { text?: string };
          includes?: {
            media?: { type?: string; url?: string; width?: number; height?: number; duration_ms?: number; preview_image_url?: string; variants?: { bit_rate?: number; content_type?: string; url?: string }[] }[];
            users?: { name?: string; username?: string }[];
          };
          errors?: { type?: string; title?: string }[];
        };
        if (!body.data) return { ...EMPTY, sourceMediaId: id, available: false, via: "platform_api" };
        const m = body.includes?.media?.[0];
        const user = body.includes?.users?.[0];
        const durationSec = m?.duration_ms ? Math.round(m.duration_ms / 100) / 10 : null;
        let formats: MediaFormat[] = [];
        if (m?.type === "photo" && m.url?.startsWith("https://")) {
          formats = [{ id: "photo", label: "Original image", ext: (m.url.split(".").pop() ?? "jpg").slice(0, 4), mimeType: m.url.endsWith(".png") ? "image/png" : "image/jpeg", width: m.width ?? null, height: m.height ?? null, fps: null, bitrate: null, sizeBytes: null, estimatedSizeBytes: null, hasVideo: false, hasAudio: false, url: m.url }];
        } else if (m?.variants) {
          formats = m.variants
            .filter((v) => v.content_type === "video/mp4" && v.url?.startsWith("https://"))
            .map((v) => {
              // X puts the rendition size in the path (…/vid/1280x720/…); variants carry no width/height fields.
              const dim = /\/(\d{2,5})x(\d{2,5})\//.exec(v.url!);
              const width = dim ? Number(dim[1]) : null, height = dim ? Number(dim[2]) : null;
              return {
                id: `mp4-${v.bit_rate ?? 0}`, label: qualityLabel(height && width ? Math.min(width, height) : height), ext: "mp4", mimeType: "video/mp4",
                width, height, fps: null, bitrate: v.bit_rate ?? null, sizeBytes: null,
                estimatedSizeBytes: v.bit_rate && durationSec ? Math.round((v.bit_rate * durationSec) / 8) : null,
                hasVideo: true, hasAudio: m.type === "video", url: v.url,
              };
            });
        }
        return {
          ...EMPTY,
          title: body.data.text?.split("\n")[0]?.slice(0, 120) || null,
          author: user ? `${user.name ?? ""} (@${user.username ?? ""})`.trim() : null,
          thumbnail: (m?.preview_image_url ?? (m?.type === "photo" ? m.url : null)) ?? null,
          durationSec, sourceMediaId: id, available: true, via: "platform_api", formats,
          definition: null,
        };
      } catch (err) {
        const e = err as { status?: number; httpStatus?: number };
        const status = e?.status ?? e?.httpStatus;
        return { ...EMPTY, sourceMediaId: id, available: status === 404 ? false : null };
      }
    },
    checkAccess(url, meta, ctx) {
      if (!xPostId(url)) return { access: "original_file", reason: "Couldn't find a post id. Copy the post link (x.com/<user>/status/<id>)." };
      if (!ctx.xBearerToken) return { access: "original_file", reason: "Reading X posts needs an X API bearer token (Admin → Integrations). Without it, upload the original file." };
      if (meta?.available === false) return { access: "unavailable", reason: "X says this post doesn't exist or isn't visible to the app." };
      if (meta?.formats && meta.formats.length === 0) return { access: "original_file", reason: "This post has no video or image the X API returns as a file." };
      return { access: "platform_api", reason: null };
    },
    getAvailableFormats: async (_url, meta) => meta.formats ?? [],
  },
  {
    id: "reddit",
    label: "Reddit",
    capabilities: { metadata: ["data_api"], originalFile: ["platform_api"], noFileReason: "Needs a Reddit app (REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET)." },
    detectSource: (c) => c.platform === "reddit",
    async extractMetadata(url, ctx) {
      const id = redditPostId(url);
      const token = id && ctx.redditAccessToken ? await ctx.redditAccessToken().catch(() => null) : null;
      if (!id || !token) return { ...EMPTY, sourceMediaId: id };
      try {
        const body = (await ctx.fetchJson(`https://oauth.reddit.com/by_id/t3_${id}?raw_json=1`, { headers: { Authorization: `Bearer ${token}` } })) as {
          data?: { children?: { data?: {
            title?: string; subreddit_name_prefixed?: string; author?: string; is_video?: boolean; is_gallery?: boolean; url?: string; post_hint?: string;
            removed_by_category?: string | null; preview?: { images?: { source?: { url?: string } }[] };
            secure_media?: { reddit_video?: { fallback_url?: string; dash_url?: string; has_audio?: boolean; width?: number; height?: number; duration?: number } } | null;
          } }[] };
        };
        const d = body.data?.children?.[0]?.data;
        if (!d || d.removed_by_category) return { ...EMPTY, sourceMediaId: id, available: false, via: "platform_api" };
        const rv = d.secure_media?.reddit_video;
        const thumb = d.preview?.images?.[0]?.source?.url;
        let formats: MediaFormat[] = [];
        if (rv?.fallback_url?.startsWith("https://")) {
          formats = [{
            id: "fallback", label: qualityLabel(rv.height ?? null), ext: "mp4", mimeType: "video/mp4", width: rv.width ?? null, height: rv.height ?? null,
            fps: null, bitrate: null, sizeBytes: null, estimatedSizeBytes: null, hasVideo: true, hasAudio: false, url: rv.fallback_url,
          }];
        } else if (!d.is_gallery && d.post_hint === "image" && d.url && /^https:\/\/i\.redd\.it\//.test(d.url)) {
          formats = [{ id: "image", label: "Original image", ext: (d.url.split(".").pop() ?? "jpg").slice(0, 4), mimeType: /\.png$/i.test(d.url) ? "image/png" : /\.gif$/i.test(d.url) ? "image/gif" : "image/jpeg", width: null, height: null, fps: null, bitrate: null, sizeBytes: null, estimatedSizeBytes: null, hasVideo: false, hasAudio: false, url: d.url }];
        }
        return {
          ...EMPTY,
          title: d.title?.slice(0, 200) ?? null,
          author: d.subreddit_name_prefixed ?? (d.author ? `u/${d.author}` : null),
          thumbnail: thumb && thumb.startsWith("https://") ? thumb : null,
          durationSec: rv?.duration ?? null, sourceMediaId: id, available: true, via: "platform_api", formats,
          dashUrl: rv?.dash_url?.startsWith("https://") ? rv.dash_url : null, hasAudio: rv?.has_audio ?? null,
        };
      } catch (err) {
        const e = err as { status?: number; httpStatus?: number };
        const status = e?.status ?? e?.httpStatus;
        return { ...EMPTY, sourceMediaId: id, available: status === 404 ? false : null };
      }
    },
    checkAccess(url, meta, ctx) {
      if (!redditPostId(url)) return { access: "original_file", reason: "Couldn't find a post id. Copy the post link (reddit.com/r/<sub>/comments/<id>/…)." };
      if (!ctx.redditAccessToken) return { access: "original_file", reason: "Reading Reddit posts needs a Reddit app (Admin → Integrations). Without it, upload the original file." };
      if (meta?.available === false) return { access: "unavailable", reason: "Reddit says this post doesn't exist or was removed." };
      if (meta?.available && !(meta.formats?.length)) return { access: "original_file", reason: "This post has no Reddit-hosted video or image (it may link elsewhere or be a gallery)." };
      return { access: "platform_api", reason: null };
    },
    /**
     * Video renditions from the API-provided DASH manifest; the best audio track is
     * attached to each (merged by the worker with ffmpeg). Falls back to the API's
     * fallback_url (video only) if the manifest can't be read.
     */
    async getAvailableFormats(_url, meta, ctx) {
      const fallback = meta.formats ?? [];
      if (!meta.dashUrl || !ctx.fetchText) return fallback;
      try {
        const { video, audio } = parseDashManifest(await ctx.fetchText(meta.dashUrl), meta.dashUrl);
        if (!video.length) return fallback;
        const bestAudio = [...audio].sort((a, b) => (b.bitrate ?? 0) - (a.bitrate ?? 0))[0];
        return video
          .map((f) => ({
            ...f,
            hasAudio: !!bestAudio,
            ...(bestAudio ? { audioUrl: bestAudio.url } : {}),
            estimatedSizeBytes: f.bitrate && meta.durationSec ? Math.round(((f.bitrate + (bestAudio?.bitrate ?? 0)) * meta.durationSec) / 8) : null,
          }))
          .sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
      } catch {
        return fallback;
      }
    },
  },
  {
    id: "pinterest",
    label: "Pinterest",
    capabilities: { metadata: [], originalFile: ["none"], noFileReason: "Pinterest's API returns pins of a connected Pinterest account only; adstools can't connect Pinterest yet." },
    detectSource: (c) => c.platform === "pinterest",
    extractMetadata: async () => ({ ...EMPTY }),
    checkAccess: () => ({ access: "original_file", reason: "Pinterest's API only returns pins of a connected Pinterest account, which adstools can't connect yet. Upload the original file instead." }),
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
  /** Set when a short link was resolved to the platform's full URL. */
  resolvedFrom: string | null;
  classification: Classification;
  source: SourceId;
  sourceLabel: string;
  capabilities: SourceCapabilities;
  metadata: SourceMetadata;
  access: AccessDecision;
  formats: MediaFormat[];
}

/**
 * detectSource → (short link → full URL) → extractMetadata → checkAccess →
 * getAvailableFormats for one link. Each adapter runs in isolation: its
 * failures become "unknown" metadata, never an exception. Throws only for an
 * invalid link.
 */
export async function inspectSource(rawUrl: string, ctx: SourceContext): Promise<SourceReport> {
  let normalizedUrl = normalizeImportUrl(rawUrl);
  if (!normalizedUrl) throw new Error("Not a valid http(s) link.");
  let resolvedFrom: string | null = null;
  if (isShortLink(normalizedUrl) && ctx.resolveRedirect) {
    const loc = await ctx.resolveRedirect(normalizedUrl).catch(() => null);
    const target = loc ? acceptShortLinkTarget(normalizedUrl, loc) : null;
    const n = target ? normalizeImportUrl(target) : null;
    if (n && !isShortLink(n)) { resolvedFrom = normalizedUrl; normalizedUrl = n; }
  }
  const c = classifyUrl(normalizedUrl);
  const adapter = adapterFor(c);
  if (!adapter) throw new Error("Not a valid http(s) link.");
  const metadata = await adapter.extractMetadata(normalizedUrl, ctx).catch(() => ({ ...EMPTY }));
  const access: AccessDecision = c.access === "none" && c.reason ? { access: "none", reason: c.reason } : adapter.checkAccess(normalizedUrl, metadata, ctx);
  const canFetch = access.access === "download" || access.access === "platform_api" || access.access === "extractor" || access.access === "connected_account" || access.access === "page_public_content_access";
  const formats = canFetch && adapter.getAvailableFormats ? await adapter.getAvailableFormats(normalizedUrl, metadata, ctx).catch(() => []) : [];
  return { normalizedUrl, resolvedFrom, classification: c, source: adapter.id, sourceLabel: adapter.label, capabilities: adapter.capabilities, metadata, access, formats };
}

/** Formats as shown to browsers: no internal fetch URLs. */
export function publicFormats(formats: MediaFormat[]): Omit<MediaFormat, "url" | "audioUrl">[] {
  return formats.map(({ url: _u, audioUrl: _a, ...rest }) => rest);
}

/** Every adapter's declared capabilities (for docs / an admin view). */
export function sourceCapabilityTable() {
  return SOURCE_ADAPTERS.map((a) => ({ source: a.id, label: a.label, ...a.capabilities }));
}


/* ------------------------- platform credentials ------------------------- */

const redditTokens = new Map<string, { token: string; expiresAt: number }>();

/**
 * Reddit app-only OAuth token (client_credentials grant) for reading public
 * posts through oauth.reddit.com. Cached until a minute before expiry. `post`
 * performs the request to Reddit's fixed token endpoint.
 */
export async function redditAppToken(
  clientId: string,
  clientSecret: string,
  post: (url: string, body: string, headers: Record<string, string>) => Promise<{ access_token?: string; expires_in?: number }>,
  now = Date.now(),
): Promise<string | null> {
  if (!clientId || !clientSecret) return null;
  const cached = redditTokens.get(clientId);
  if (cached && cached.expiresAt > now + 60_000) return cached.token;
  const basic = typeof Buffer !== "undefined" ? Buffer.from(`${clientId}:${clientSecret}`).toString("base64") : btoa(`${clientId}:${clientSecret}`);
  const r = await post("https://www.reddit.com/api/v1/access_token", "grant_type=client_credentials", {
    Authorization: `Basic ${basic}`,
    "Content-Type": "application/x-www-form-urlencoded",
    "User-Agent": REDDIT_USER_AGENT,
  });
  if (!r.access_token) return null;
  redditTokens.set(clientId, { token: r.access_token, expiresAt: now + (r.expires_in ?? 3600) * 1000 });
  return r.access_token;
}

/** Reddit requires a descriptive User-Agent on every API request. */
export const REDDIT_USER_AGENT = "web:adstools-importer:1.0 (by adstools)";

/** CDN hosts each platform's API hands out for media; downloads must stay on them (redirects included). */
export const MEDIA_CDN_HOSTS: Partial<Record<SourceId, string[]>> = {
  facebook: ["fbcdn.net", "facebook.com"],
  instagram: ["cdninstagram.com", "fbcdn.net"],
  x: ["video.twimg.com", "pbs.twimg.com"],
  reddit: ["v.redd.it", "i.redd.it"],
};
