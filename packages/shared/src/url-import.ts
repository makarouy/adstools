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
  | "facebook";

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

const SOCIAL_REASON: Record<SocialPlatform, string> = {
  youtube:
    "YouTube links are web pages, not video files. We can show the title and thumbnail. To publish, import your own video from YouTube Studio or upload the original file.",
  tiktok:
    "TikTok links are web pages, not video files. We can show the title and thumbnail. To publish, upload the original file.",
  instagram:
    "Instagram links are web pages. We can show public metadata via oEmbed. To publish, connect the account or upload the original file.",
  facebook:
    "For a Facebook video you own, connect the Page and we can import it via the Graph API. Otherwise upload the original file.",
};

const PLATFORM_LABEL: Record<SocialPlatform, string> = {
  youtube: "YouTube video",
  tiktok: "TikTok video",
  instagram: "Instagram video",
  facebook: "Facebook video",
};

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
