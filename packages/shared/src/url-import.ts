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
  | "capcut";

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
}

export const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv|avi|m3u8)(?:$|[?#])/i;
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
  if (host.endsWith("dropbox.com")) {
    u.searchParams.set("dl", "1");
    return { provider: "dropbox", fetchUrl: u.toString() };
  }
  if (host.endsWith("dl.dropboxusercontent.com")) {
    return { provider: "dropbox", fetchUrl: u.toString() };
  }

  // Google Drive file link → uc?export=download&id=FILE_ID.
  if (host === "drive.google.com" || host === "docs.google.com") {
    const m = u.pathname.match(/\/file\/d\/([^/]+)/) || u.pathname.match(/\/d\/([^/]+)/);
    const id = m?.[1] ?? u.searchParams.get("id");
    if (id) {
      return {
        provider: "google_drive",
        fetchUrl: `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`,
      };
    }
    return { provider: "google_drive", fetchUrl: u.toString() };
  }

  // OneDrive share → append download=1.
  if (host.endsWith("1drv.ms") || host.endsWith("onedrive.live.com") || host.endsWith("sharepoint.com")) {
    u.searchParams.set("download", "1");
    return { provider: "onedrive", fetchUrl: u.toString() };
  }

  // S3 and Cloudinary are already direct object URLs.
  if (host.endsWith("amazonaws.com") || /\.s3[.-]/.test(host)) {
    return { provider: "s3", fetchUrl: u.toString() };
  }
  if (host.endsWith("cloudinary.com")) {
    return { provider: "cloudinary", fetchUrl: u.toString() };
  }
  return null;
}

/* --------------------------- social platforms -------------------------- */

export function detectPlatform(hostname: string): SocialPlatform | null {
  const h = hostname.toLowerCase().replace(/^www\./, "");
  if (h === "youtube.com" || h === "m.youtube.com" || h === "youtu.be") return "youtube";
  if (h.endsWith("tiktok.com")) return "tiktok";
  if (h.endsWith("instagram.com")) return "instagram";
  if (h.endsWith("facebook.com") || h === "fb.watch" || h.endsWith("fb.com")) return "facebook";
  if (h === "threads.net" || h.endsWith(".threads.net") || h === "threads.com" || h.endsWith(".threads.com")) return "threads";
  if (h === "capcut.com" || h.endsWith(".capcut.com")) return "capcut";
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
): { endpoint: string; needsToken: boolean } | null {
  const e = encodeURIComponent(url);
  switch (platform) {
    case "youtube":
      return { endpoint: `https://www.youtube.com/oembed?url=${e}&format=json`, needsToken: false };
    case "tiktok":
      return { endpoint: `https://www.tiktok.com/oembed?url=${e}`, needsToken: false };
    case "facebook":
      return { endpoint: `https://graph.facebook.com/v26.0/oembed_video?url=${e}`, needsToken: true };
    case "instagram":
      return { endpoint: `https://graph.facebook.com/v26.0/instagram_oembed?url=${e}`, needsToken: true };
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
};

/** Platforms with an authorized, owner-only file API wired in the worker. */
export const AUTHORIZED_IMPORT_PLATFORMS: SocialPlatform[] = ["facebook", "instagram"];

const PLATFORM_LABEL: Record<SocialPlatform, string> = {
  youtube: "YouTube video",
  tiktok: "TikTok video",
  instagram: "Instagram video",
  facebook: "Facebook video",
  threads: "Threads video",
  capcut: "CapCut video",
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

export function classifyUrl(raw: string): Classification {
  const u = parseHttpUrl(raw);
  if (!u) {
    return { kind: "invalid", fetchUrl: raw, host: "", downloadable: false, label: "Invalid link" };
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
      label: `${cloud.provider.replace("_", " ")} file`,
    };
  }

  if (VIDEO_EXT_RE.test(u.pathname)) {
    return { kind: "direct", fetchUrl: u.toString(), host, downloadable: true, label: "Direct video file" };
  }

  // Unknown https host with no video extension: let the worker decide by the
  // response Content-Type (it may still be a direct video served without an ext).
  return { kind: "generic", fetchUrl: u.toString(), host, downloadable: true, label: "Video link" };
}
