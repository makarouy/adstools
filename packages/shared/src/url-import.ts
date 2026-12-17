/**
 * Video URL import: classification, cloud-link normalization, oEmbed metadata
 * endpoints, and SSRF address guards.
 *
 * This module is pure and dependency-free so it can be unit-tested and shared
 * between the API (which classifies and validates on request) and the worker
 * (which performs the actual network fetch behind a DNS-pinned safe client).
 *
 * Legality: we never bypass DRM, access controls, or robots restrictions, and
 * we never assume a social URL is downloadable. For social links we fetch only
 * public oEmbed metadata (title/thumbnail); the original file is imported only
 * when the platform's own API provides it for content the user owns, otherwise
 * the UI falls back to "connect account" or "upload the original file".
 */

export type ImportKind =
  | "direct" // a direct video file URL (…/clip.mp4)
  | "cloud" // a cloud-storage share link we can turn into a direct download
  | "social" // a social platform page — metadata only, file via API/upload
  | "generic" // unknown https URL — decided by Content-Type at fetch time
  | "invalid"; // not a usable http(s) URL

export type SocialPlatform =
  | "youtube"
  | "tiktok"
  | "instagram"
  | "facebook"
  | "threads"
  | "capcut"
  | "x"
  | "reddit"
  | "pinterest";

export type CloudProvider =
  | "google_drive"
  | "dropbox"
  | "onedrive"
  | "s3"
  | "cloudinary";

export interface Classification {
  kind: ImportKind;
  /** The URL to actually fetch (cloud links normalized to direct download). */
  fetchUrl: string;
  host: string;
  platform?: SocialPlatform;
  cloud?: CloudProvider;
  /** True when the bytes can be fetched directly (direct/cloud/generic). */
  downloadable: boolean;
  /** Human-readable label, e.g. "YouTube video", "Direct video file". */
  label: string;
  /** Why a social link isn't directly downloadable (for the UI fallback). */
  reason?: string;
  /** What the link points at, as far as the URL alone tells. */
  mediaType: "video" | "image" | "unknown";
  /**
   * How the file can be obtained:
   *  - download: fetched directly (direct file, public cloud share, unknown link);
   *  - connected_account: only via the platform's API for content owned by a
   *    connected account (Facebook Page / Instagram account);
   *  - original_file: the platform provides no file API — upload the original.
   */
  access: "download" | "connected_account" | "platform_api" | "original_file" | "none";
}

export const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv|avi|m3u8)(?:$|[?#])/i;
export const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif)(?:$|[?#])/i;
export const MAX_IMPORT_BYTES = Number(process.env.MAX_IMPORT_BYTES ?? 2_000_000_000);
export const ALLOWED_VIDEO_MIME = [
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-m4v",
  "video/x-matroska",
  "application/octet-stream", // some CDNs serve videos as octet-stream
];

/** Parse a string into an http(s) URL, rejecting anything unusable or unsafe. */
export function parseHttpUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null; // creds in URL → reject
  if (!u.hostname) return null;
  return u;
}

/* ----------------------------- SSRF guards ----------------------------- */

/** True if an IPv4 string is private, loopback, link-local, or otherwise reserved. */
export function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const o = parts.map((p) => Number(p));
  if (o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = o as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true; // 0/8, 10/8, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 192 && b === 0) return true; // 192.0.0/24, 192.0.2/24
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51) return true; // TEST-NET-2
  if (a === 203 && b === 0) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/** True if an IPv6 string is loopback, ULA, link-local, or maps to a private IPv4. */
export function isPrivateIpv6(ip: string): boolean {
  const addr = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (addr === "::1" || addr === "::") return true;
  if (addr.startsWith("fe8") || addr.startsWith("fe9") || addr.startsWith("fea") || addr.startsWith("feb")) return true; // link-local fe80::/10
  if (addr.startsWith("fc") || addr.startsWith("fd")) return true; // ULA fc00::/7
  // IPv4-mapped (::ffff:a.b.c.d) → check the embedded IPv4.
  const mapped = addr.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]!);
  return false;
}

export function isPrivateIp(ip: string): boolean {
  return ip.includes(":") ? isPrivateIpv6(ip) : isPrivateIpv4(ip);
}

/** Obviously-unsafe hostnames rejected before any DNS resolution. */
export function isForbiddenHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")) return true;
  if (h === "metadata" || h === "metadata.google.internal") return true;
  // Literal IP hostnames are checked against the private ranges directly.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) && isPrivateIpv4(h)) return true;
  if (h.includes(":") && isPrivateIpv6(h)) return true;
  return false;
}

/* --------------------------- cloud providers --------------------------- */

function normalizeCloud(u: URL): { provider: CloudProvider; fetchUrl: string } | null {
  const host = u.hostname.toLowerCase();

  // Dropbox share → force direct download.
  if (hostIs(host, "dropbox.com") && !hostIs(host, "dl.dropboxusercontent.com")) {
    // /scl/fi/… and /s/… are single files; keep rlkey (the share key) — without it
    // Dropbox answers 403/404. dl=1 asks for the file instead of the preview page.
    u.searchParams.set("dl", "1");
    u.searchParams.delete("raw");
    return { provider: "dropbox", fetchUrl: u.toString() };
  }
  if (hostIs(host, "dropboxusercontent.com")) {
    return { provider: "dropbox", fetchUrl: u.toString() };
  }

  // Google Drive file link → uc?export=download&id=FILE_ID.
  if (host === "drive.google.com" || host === "docs.google.com") {
    const m = u.pathname.match(/\/file\/d\/([^/]+)/) || u.pathname.match(/\/d\/([^/]+)/);
    const id = m?.[1] ?? u.searchParams.get("id");
    if (id) {
      return {
        provider: "google_drive",
        // drive.usercontent.google.com is where Drive's own "Download" button goes;
        // confirm=t is that button's "download anyway" for files too large to virus-scan.
        // Only files shared as "Anyone with the link" are reachable this way.
        fetchUrl: `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`,
      };
    }
    return { provider: "google_drive", fetchUrl: u.toString() };
  }

  // OneDrive share → append download=1.
  if (hostIs(host, "1drv.ms") || hostIs(host, "onedrive.live.com") || hostIs(host, "sharepoint.com")) {
    u.searchParams.set("download", "1");
    return { provider: "onedrive", fetchUrl: u.toString() };
  }

  // S3 and Cloudinary are already direct object URLs.
  if (hostIs(host, "amazonaws.com") || /\.s3[.-]/.test(host)) {
    return { provider: "s3", fetchUrl: u.toString() };
  }
  if (hostIs(host, "cloudinary.com")) {
    return { provider: "cloudinary", fetchUrl: u.toString() };
  }
  return null;
}

/* --------------------------- social platforms -------------------------- */

/** True when `host` is `domain` itself or a subdomain of it (not merely ending in the same letters). */
export function hostIs(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return h === domain || h.endsWith(`.${domain}`);
}

export function detectPlatform(hostname: string): SocialPlatform | null {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (hostIs(h, "youtube.com") || h === "youtu.be" || hostIs(h, "youtube-nocookie.com")) return "youtube";
  if (hostIs(h, "tiktok.com")) return "tiktok";
  if (hostIs(h, "instagram.com") || h === "instagr.am") return "instagram";
  if (hostIs(h, "facebook.com") || h === "fb.watch" || hostIs(h, "fb.com")) return "facebook";
  if (hostIs(h, "threads.net") || hostIs(h, "threads.com")) return "threads";
  if (hostIs(h, "capcut.com")) return "capcut";
  if (hostIs(h, "x.com") || hostIs(h, "twitter.com")) return "x";
  if (hostIs(h, "reddit.com") || h === "redd.it") return "reddit";
  if (hostIs(h, "pinterest.com") || h === "pin.it" || /(^|\.)pinterest\.[a-z.]{2,6}$/.test(h)) return "pinterest";
  return null;
}

/**
 * Public oEmbed endpoint for a social URL, used to fetch title/thumbnail
 * without downloading the video. YouTube and TikTok expose token-free oEmbed;
 * Facebook and Instagram require an app token (Graph oEmbed), so we flag those.
 */
export function oembedEndpoint(
  platform: SocialPlatform,
  url: string,
  /** Meta app access token ("APP_ID|APP_SECRET"); Meta's oEmbed also needs the app's oEmbed Read feature. */
  appToken?: string,
): { endpoint: string; needsToken: boolean } | null {
  const e = encodeURIComponent(url);
  const token = appToken ? `&access_token=${encodeURIComponent(appToken)}` : "";
  const graph = `https://graph.facebook.com/${(typeof process !== "undefined" && process.env?.FB_API_VERSION) || "v26.0"}`;
  switch (platform) {
    case "youtube":
      return { endpoint: `https://www.youtube.com/oembed?url=${e}&format=json`, needsToken: false };
    case "tiktok":
      return { endpoint: `https://www.tiktok.com/oembed?url=${e}`, needsToken: false };
    case "facebook":
      return { endpoint: `${graph}/oembed_video?url=${e}&omitscript=true${token}`, needsToken: !appToken };
    case "instagram":
      return { endpoint: `${graph}/instagram_oembed?url=${e}&omitscript=true${token}`, needsToken: !appToken };
    default:
      return null;
  }
}

/**
 * Why each platform's link is (or isn't) importable. Only Facebook and
 * Instagram offer an official API that returns the video file, and only for
 * content owned by an account connected to this workspace.
 */
export const SOCIAL_REASON: Record<SocialPlatform, string> = {
  facebook:
    "Facebook videos can be imported only from a Page connected to this workspace (via the Graph API). For other videos, upload the original file.",
  instagram:
    "Instagram videos can be imported only from an Instagram account connected to this workspace (via the Instagram Graph API). For other videos, upload the original file.",
  youtube:
    "YouTube's API doesn't provide video files. If it's your video, download it in YouTube Studio and upload the file here.",
  tiktok:
    "TikTok's APIs don't provide video files. Upload the original file instead.",
  threads:
    "Threads accounts can't be connected to adstools yet, so the video can't be fetched. Upload the original file instead.",
  capcut:
    "CapCut has no public API for exporting videos. Export the video from CapCut and upload the file here.",
  x: "X posts are read through the X API (needs an X API bearer token in Admin → Integrations). Without it, upload the original file.",
  reddit: "Reddit posts are read through the Reddit API (needs a Reddit app in Admin → Integrations). Without it, upload the original file.",
  pinterest:
    "Pinterest's API only returns pins of a connected Pinterest account, which adstools can't connect yet. Upload the original file instead.",
};

/** Platforms with an authorized, owner-only file API wired in the worker. */
export const AUTHORIZED_IMPORT_PLATFORMS: SocialPlatform[] = ["facebook", "instagram"];
/** Platforms whose official API returns media files with an app credential (no connected account). */
export const PLATFORM_API_IMPORT: SocialPlatform[] = ["x", "reddit"];

const PLATFORM_LABEL: Record<SocialPlatform, string> = {
  youtube: "YouTube video",
  tiktok: "TikTok video",
  instagram: "Instagram video",
  facebook: "Facebook video",
  threads: "Threads video",
  capcut: "CapCut video",
  x: "X post",
  reddit: "Reddit post",
  pinterest: "Pinterest pin",
};

/** Facebook video id from the common URL shapes, or null (e.g. fb.watch short links). */
export function facebookVideoId(raw: string): string | null {
  const u = parseHttpUrl(raw);
  if (!u) return null;
  const v = u.searchParams.get("v");
  if (v && /^\d{5,}$/.test(v)) return v; // /watch/?v=…, video.php?v=…
  const m = u.pathname.match(/\/(?:videos|reel|reels)\/(?:[^/]+\/)?(\d{5,})(?:\/|$)/);
  return m ? m[1]! : null;
}

/** Instagram shortcode from /p/…, /reel/…, /reels/…, /tv/… URLs, or null. */
export function instagramShortcode(raw: string): string | null {
  const u = parseHttpUrl(raw);
  if (!u) return null;
  const m = u.pathname.match(/^\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/);
  return m ? m[1]! : null;
}

/**
 * Identify a media file by its first bytes (magic numbers), independent of the
 * Content-Type the server claimed. Returns the real MIME type, or null.
 */
export function sniffMediaType(head: Uint8Array): string | null {
  const b = head;
  const ascii = (from: number, len: number) => String.fromCharCode(...b.subarray(from, from + len));
  if (b.length >= 12 && ascii(4, 4) === "ftyp") {
    return ascii(8, 4) === "qt  " ? "video/quicktime" : "video/mp4";
  }
  if (b.length >= 8 && ["moov", "mdat", "wide", "free", "skip", "pnot"].includes(ascii(4, 4))) return "video/quicktime";
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 3) === "PNG") return "image/png";
  if (b.length >= 6 && ascii(0, 4) === "GIF8") return "image/gif";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "image/webp";
  return null;
}

/* ------------------------------ classify ------------------------------- */

/** Dropbox/Drive links to a folder (not a single file). */
export function isCloudFolderLink(raw: string): boolean {
  const u = parseHttpUrl(raw);
  if (!u) return false;
  const h = u.hostname.toLowerCase();
  if (hostIs(h, "dropbox.com")) return /^\/(scl\/fo|sh)\//.test(u.pathname);
  if (h === "drive.google.com") return /^\/drive\/(u\/\d+\/)?folders\//.test(u.pathname);
  return false;
}

export function classifyUrl(raw: string): Classification {
  const u = parseHttpUrl(raw);
  if (!u) {
    return { kind: "invalid", fetchUrl: raw, host: "", downloadable: false, label: "Invalid link", mediaType: "unknown", access: "none" };
  }
  const host = u.hostname.toLowerCase();

  // Social platforms first (a facebook.com/…/video.mp4 path is still social).
  const platform = detectPlatform(host);
  if (platform) {
    return {
      kind: "social",
      fetchUrl: u.toString(),
      host,
      platform,
      downloadable: false,
      label: PLATFORM_LABEL[platform],
      reason: SOCIAL_REASON[platform],
      mediaType: "video",
      access: AUTHORIZED_IMPORT_PLATFORMS.includes(platform) ? "connected_account" : PLATFORM_API_IMPORT.includes(platform) ? "platform_api" : "original_file",
    };
  }

  const mediaType = VIDEO_EXT_RE.test(u.pathname) ? "video" : IMAGE_EXT_RE.test(u.pathname) ? "image" : "unknown";
  if (isCloudFolderLink(u.toString())) {
    const provider: CloudProvider = hostIs(host, "dropbox.com") ? "dropbox" : "google_drive";
    return {
      kind: "cloud", fetchUrl: u.toString(), host, cloud: provider, downloadable: false, label: `${CLOUD_LABEL[provider].replace(" file", "")} folder`,
      mediaType: "unknown", access: "none", reason: "This is a link to a folder, not a file. Open the folder, share the single video or image, and paste that link.",
    };
  }
  const cloud = normalizeCloud(u);
  if (cloud) {
    return {
      kind: "cloud",
      fetchUrl: cloud.fetchUrl,
      host,
      cloud: cloud.provider,
      downloadable: true,
      label: CLOUD_LABEL[cloud.provider],
      mediaType,
      access: "download",
    };
  }

  if (mediaType !== "unknown") {
    return { kind: "direct", fetchUrl: u.toString(), host, downloadable: true, label: mediaType === "image" ? "Direct image file" : "Direct video file", mediaType, access: "download" };
  }

  // Unknown https host with no media extension: let the worker decide by the
  // response Content-Type and file signature (it may still be a media file).
  return { kind: "generic", fetchUrl: u.toString(), host, downloadable: true, label: "Media link", mediaType, access: "download" };
}

const CLOUD_LABEL: Record<CloudProvider, string> = {
  google_drive: "Google Drive file",
  dropbox: "Dropbox file",
  onedrive: "OneDrive file",
  s3: "S3 file",
  cloudinary: "Cloudinary file",
};

/* ----------------------------- normalization ---------------------------- */

/** Query parameters that only track the click; safe to drop on social links. */
const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "igsh", "igshid", "mibextid", "si", "feature", "_r", "_t", "is_from_webapp",
  "sender_device", "share_app_id", "share_link_id", "rdid", "sfnsn", "app", "ref", "refsrc", "__tn__", "__cft__[0]",
]);

/**
 * Canonical form of a link, used to detect duplicates and as the stored source.
 * Social links lose tracking parameters and short-link forms (youtu.be,
 * /shorts/, m.facebook.com). Anything else keeps its query string intact —
 * a direct or cloud URL's query can be a signature — and only loses the #fragment.
 */
export function normalizeImportUrl(raw: string): string | null {
  const u = parseHttpUrl(raw);
  if (!u) return null;
  u.hash = "";
  u.hostname = u.hostname.toLowerCase().replace(/\.$/, "");
  const platform = detectPlatform(u.hostname);
  if (!platform) return u.toString();

  for (const k of [...u.searchParams.keys()]) {
    if (k.startsWith("utm_") || TRACKING_PARAMS.has(k)) u.searchParams.delete(k);
  }
  if (platform === "youtube") {
    const id = youtubeVideoId(u.toString());
    if (id) return `https://www.youtube.com/watch?v=${id}`;
  }
  if (platform === "facebook" && (u.hostname === "m.facebook.com" || u.hostname === "web.facebook.com" || u.hostname === "facebook.com")) {
    u.hostname = "www.facebook.com";
  }
  if (platform === "instagram" && u.hostname !== "www.instagram.com" && hostIs(u.hostname, "instagram.com")) u.hostname = "www.instagram.com";
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "");
  return u.toString();
}

/** YouTube video id from watch, youtu.be, /shorts/, /embed/, /live/ and /v/ links. */
export function youtubeVideoId(raw: string): string | null {
  const u = parseHttpUrl(raw);
  if (!u || detectPlatform(u.hostname) !== "youtube") return null;
  const ok = (id: string | null | undefined) => (id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null);
  if (u.hostname.toLowerCase() === "youtu.be") return ok(u.pathname.split("/")[1]);
  const v = ok(u.searchParams.get("v"));
  if (v) return v;
  const m = u.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
  return ok(m?.[1]);
}

/** TikTok video id from /@user/video/<id> links (short vm./vt. links have none until resolved). */
export function tiktokVideoId(raw: string): string | null {
  const u = parseHttpUrl(raw);
  if (!u || detectPlatform(u.hostname) !== "tiktok") return null;
  return u.pathname.match(/\/video\/(\d{6,})/)?.[1] ?? null;
}

/**
 * Links in pasted text: split on whitespace, commas and semicolons, keep
 * http(s) URLs, drop duplicates by canonical form (first one wins). Returns the
 * kept links and the pieces that weren't links.
 */
export function extractUrls(text: string, max = 20): { urls: string[]; rejected: string[]; truncated: boolean } {
  const seen = new Set<string>();
  const urls: string[] = [];
  const rejected: string[] = [];
  for (const piece of text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)) {
    const n = normalizeImportUrl(piece);
    if (!n) { rejected.push(piece); continue; }
    if (seen.has(n)) continue;
    seen.add(n);
    urls.push(piece);
  }
  return { urls: urls.slice(0, max), rejected, truncated: urls.length > max };
}

/** Title/thumbnail/author from an oEmbed response; anything missing is null, nothing is invented. */
export function parseOembed(json: unknown): { title: string | null; thumbnail: string | null; author: string | null } {
  const o = (json && typeof json === "object" ? json : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : null);
  const thumb = str(o.thumbnail_url);
  return { title: str(o.title), thumbnail: thumb && /^https:\/\//i.test(thumb) ? thumb : null, author: str(o.author_name) };
}

/** X/Twitter post id from /<user>/status/<id> links. */
export function xPostId(raw: string): string | null {
  const u = parseHttpUrl(raw);
  if (!u || detectPlatform(u.hostname) !== "x") return null;
  return u.pathname.match(/\/status(?:es)?\/(\d{5,25})/)?.[1] ?? null;
}

/** Reddit post id (base36) from /r/<sub>/comments/<id>/… or redd.it/<id>. */
export function redditPostId(raw: string): string | null {
  const u = parseHttpUrl(raw);
  if (!u || detectPlatform(u.hostname) !== "reddit") return null;
  if (u.hostname.toLowerCase() === "redd.it") return u.pathname.match(/^\/([a-z0-9]{4,10})$/i)?.[1]?.toLowerCase() ?? null;
  return u.pathname.match(/\/comments\/([a-z0-9]{4,10})(?:\/|$)/i)?.[1]?.toLowerCase() ?? null;
}

/**
 * Short/share links that only redirect to the real post URL. They may be
 * resolved by reading ONE redirect Location — never by fetching the content —
 * and only if the target is on the same platform.
 */
export function isShortLink(raw: string): boolean {
  const u = parseHttpUrl(raw);
  if (!u) return false;
  const h = u.hostname.toLowerCase();
  return h === "fb.watch" || h === "vm.tiktok.com" || h === "vt.tiktok.com" || h === "pin.it"
    || (hostIs(h, "reddit.com") && /^\/r\/[^/]+\/s\/[A-Za-z0-9]+/.test(u.pathname));
}

/** Accept a short link's redirect target only if it stays on the same platform. */
export function acceptShortLinkTarget(shortUrl: string, location: string): string | null {
  const from = parseHttpUrl(shortUrl);
  let to: URL | null = null;
  try { to = new URL(location, shortUrl); } catch { return null; }
  if (!from || !to || (to.protocol !== "https:" && to.protocol !== "http:") || to.username || to.password) return null;
  const a = detectPlatform(from.hostname);
  return a && detectPlatform(to.hostname) === a ? to.toString() : null;
}
