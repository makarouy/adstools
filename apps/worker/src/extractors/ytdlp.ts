/**
 * Media extractor: yt-dlp (+ ffmpeg) for public YouTube and Facebook videos.
 *
 * Safety model:
 * - The URL is validated first (https, YouTube/Facebook host, no credentials)
 *   and passed after `--`, so it can never be read as an option.
 * - yt-dlp runs via spawn/execFile with an argument array: no shell.
 * - Only the youtube / facebook extractors are enabled (`--use-extractors`), so
 *   the generic extractor can't be pointed at arbitrary or internal hosts.
 * - No config files, plugins, cookies, logins, remote components, or
 *   browser impersonation. Private, members-only, age-gated or bot-checked
 *   videos fail with a clear reason; nothing tries to get around those checks.
 * - Output goes to a fresh temp directory owned by the job.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyUrl, facebookVideoLink, hostIs, youtubeVideoId, type ExtractorPreset } from "@socialflow/shared";

export const YTDLP_BIN = () => process.env.YTDLP_PATH || "yt-dlp";
const INFO_TIMEOUT_MS = () => Number(process.env.YTDLP_INFO_TIMEOUT_MS ?? 90_000);
const DOWNLOAD_TIMEOUT_MS = () => Number(process.env.YTDLP_DOWNLOAD_TIMEOUT_MS ?? 60 * 60_000);
const MAX_BYTES = () => Number(process.env.MAX_IMPORT_BYTES ?? 2_000_000_000);

/** Why the extractor couldn't produce the file. `kind` decides retry and UI status. */
export class ExtractorError extends Error {
  constructor(
    message: string,
    readonly kind: "permission" | "unavailable" | "unsupported" | "format_unavailable" | "live" | "too_large" | "not_installed" | "rate_limited" | "transient",
  ) {
    super(message);
  }
  get retryable(): boolean {
    return this.kind === "rate_limited" || this.kind === "transient";
  }
}

export interface ExtractedFormat {
  id: string;
  ext: string;
  width: number | null;
  height: number | null;
  fps: number | null;
  vcodec: string | null;
  acodec: string | null;
  bitrateKbps: number | null;
  sizeBytes: number | null;
}

export interface ExtractedInfo {
  id: string | null;
  title: string | null;
  author: string | null;
  durationSec: number | null;
  thumbnail: string | null;
  isLive: boolean;
  extractor: string | null;
  formats: ExtractedFormat[];
}

export interface ExtractProgress {
  bytes: number;
  total: number | null;
  speedBps: number | null;
  etaSec: number | null;
  /** 1-based stream number (video, then audio, for split formats). */
  part: number;
}

/** A link the extractor may read: https YouTube video or Facebook video, nothing else. */
export function validateExtractorUrl(raw: string): { url: string; platform: "youtube" | "facebook" } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ExtractorError("Not a valid link.", "unsupported");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new ExtractorError("Only http(s) links can be imported.", "unsupported");
  if (u.username || u.password) throw new ExtractorError("Links with embedded credentials aren't accepted.", "unsupported");
  u.protocol = "https:";
  const c = classifyUrl(u.toString());
  if (c.platform === "youtube") {
    const id = youtubeVideoId(u.toString());
    if (!id) throw new ExtractorError("Paste the link of a single YouTube video (watch?v=…, youtu.be/…, or /shorts/…).", "unsupported");
    // A canonical URL: drops playlist/index/tracking parameters and keeps yt-dlp on one video.
    return { url: `https://www.youtube.com/watch?v=${id}`, platform: "youtube" };
  }
  if (c.platform === "facebook" && ["facebook.com", "fb.watch"].some((d) => hostIs(u.hostname, d)) && facebookVideoLink(u.toString())) {
    u.hash = "";
    return { url: u.toString(), platform: "facebook" };
  }
  throw new ExtractorError("Only YouTube and Facebook video links are read by the media extractor.", "unsupported");
}

/** Arguments every yt-dlp run gets. */
export function baseArgs(): string[] {
  const args = [
    "--ignore-config", // no system/user config can add options (e.g. --exec)
    "--no-plugin-dirs",
    "--use-extractors", "youtube,facebook,facebook:reel", // never the generic extractor
    "--no-cookies", "--no-cookies-from-browser", // never a logged-in session
    "--no-remote-components", // use the bundled challenge scripts; download nothing else
    "--no-js-runtimes", "--js-runtimes", `node${process.env.YTDLP_NODE_PATH ? `:${process.env.YTDLP_NODE_PATH}` : ""}`,
    "--no-playlist",
    "--no-batch-file",
    "--no-exec",
    "--no-mtime",
    "--no-warnings",
    "--socket-timeout", "30",
    "--retries", "3",
    "--fragment-retries", "5",
  ];
  if (process.env.FFMPEG_PATH && process.env.FFMPEG_PATH !== "ffmpeg") args.push("--ffmpeg-location", process.env.FFMPEG_PATH);
  return args;
}

/**
 * Format selection per preset. Both end as an MP4 container (merged/remuxed by
 * ffmpeg, stream copy). "mp4-1080" prefers H.264 + AAC at ≤1080p; the worker
 * converts to H.264 afterwards if the platform only had other codecs.
 */
export function formatArgs(preset: ExtractorPreset, fallback = false): string[] {
  if (fallback) return ["-f", "bv*+ba/b", "--merge-output-format", "mp4", "--remux-video", "mp4"];
  if (preset === "best") return ["-f", "bv*+ba/b", "-S", "res,fps,br", "--merge-output-format", "mp4", "--remux-video", "mp4"];
  return [
    "-f", "bv*[height<=1080][vcodec^=avc1]+ba[acodec^=mp4a]/b[height<=1080][vcodec^=avc1]/bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b",
    "-S", "res:1080,vcodec:h264,acodec:aac,ext:mp4:m4a",
    "--merge-output-format", "mp4", "--remux-video", "mp4",
  ];
}

export function downloadArgs(url: string, preset: ExtractorPreset, outDir: string, fallback = false): string[] {
  return [
    ...baseArgs(),
    ...formatArgs(preset, fallback),
    "--max-filesize", String(MAX_BYTES()),
    "--restrict-filenames",
    "--paths", outDir,
    "--output", "media.%(ext)s",
    "--newline",
    "--progress",
    "--progress-template", "download:SFPROG %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s %(progress.status)s",
    "--progress-template", "postprocess:SFPOST %(progress.postprocessor)s %(progress.status)s",
    "--",
    url,
  ];
}

export function infoArgs(url: string): string[] {
  return [...baseArgs(), "--dump-single-json", "--skip-download", "--", url];
}

/** One "SFPROG …" line → numbers (yt-dlp prints "NA" for unknown values). */
export function parseProgressLine(line: string): { bytes: number; total: number | null; speedBps: number | null; etaSec: number | null; finished: boolean } | null {
  const m = line.match(/^SFPROG (\S+) (\S+) (\S+) (\S+) (\S+) (\S+)/);
  if (!m) return null;
  const n = (v: string) => (v === "NA" || v === "None" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
  const bytes = n(m[1]!);
  if (bytes === null) return null;
  const total = n(m[2]!) ?? n(m[3]!);
  return { bytes, total: total ? Math.round(total) : null, speedBps: n(m[4]!) === null ? null : Math.round(n(m[4]!)!), etaSec: n(m[5]!) === null ? null : Math.round(n(m[5]!)!), finished: m[6] === "finished" };
}

/** Remove signed CDN URLs and local paths from yt-dlp messages before they're stored or shown. */
export function sanitizeMessage(s: string): string {
  return s
    .replace(/https?:\/\/[^\s'"<>]+/g, (u) => {
      try { return new URL(u).hostname; } catch { return "a link"; }
    })
    .replace(/(?:\/tmp|\/var|\/home|\/root)\/[^\s'"]+/g, "a temporary file")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/** yt-dlp's last "ERROR:" line → a precise, user-facing ExtractorError. */
export function classifyFailure(stderr: string, platform: "youtube" | "facebook" = "youtube"): ExtractorError {
  const errLine = stderr.split("\n").filter((l) => /ERROR:/.test(l)).pop() ?? stderr.split("\n").filter(Boolean).pop() ?? "";
  const msg = sanitizeMessage(errLine.replace(/^.*?ERROR:\s*(\[[^\]]+\]\s*)?([\w-]+:\s*)?/, ""));
  const name = platform === "youtube" ? "YouTube" : "Facebook";
  const t = errLine.toLowerCase();
  if (/requested format is not available|no video formats found/.test(t)) return new ExtractorError(`${name} didn't offer the requested format.`, "format_unavailable");
  if (/sign in to confirm (you|you're|you’re) not a bot|confirm you are not a bot/.test(t)) {
    return new ExtractorError(`${name} asked for a sign-in to confirm this isn't a bot. adstools doesn't sign in or bypass these checks — try again later, or upload the original file.`, "rate_limited");
  }
  if (/sign in to confirm your age|age-restricted|inappropriate for some users/.test(t)) return new ExtractorError(`${name} only shows this video to signed-in adults. adstools doesn't sign in to accounts — upload the original file instead.`, "permission");
  if (/private video|this video is private|members-only|join this channel|available to music premium|requires payment|purchase|login required|log in|you must be logged in|only available for registered users|content isn't available|permission/.test(t)) {
    return new ExtractorError(`This ${name} video is private or restricted to certain viewers. adstools only reads public videos — upload the original file instead.`, "permission");
  }
  if (/is live|live event|this live|premieres in|will begin in|is upcoming/.test(t)) return new ExtractorError("Live streams and upcoming premieres can't be imported until they've finished. Try again after the broadcast.", "live");
  if (/video unavailable|has been removed|no longer available|not available|does not exist|copyright claim|terminated|http error 404|http error 410/.test(t)) {
    return new ExtractorError(`${name} says this video isn't available (removed, private, or blocked in the server's region).${msg ? ` (${msg})` : ""}`, "unavailable");
  }
  if (/unsupported url/.test(t)) return new ExtractorError("This link isn't a single video the extractor can read. Paste the video's own link.", "unsupported");
  if (/larger than max-filesize|file is larger than/.test(t)) return new ExtractorError(`The video is larger than this server accepts (${Math.round(MAX_BYTES() / 1e6)} MB).`, "too_large");
  if (/http error 429|too many requests|rate.?limit/.test(t)) return new ExtractorError(`${name} is rate-limiting requests from this server. The import will retry later.`, "rate_limited");
  return new ExtractorError(msg ? `The extractor failed: ${msg}` : "The extractor failed without a message.", "transient");
}

type Spawn = typeof spawn;

function run(args: string[], opts: { timeoutMs: number; signal?: AbortSignal; onLine?: (line: string) => void; spawnFn?: Spawn }): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      // Argument array, no shell. Env is the worker's (proxy settings apply); nothing user-supplied goes there.
      child = (opts.spawnFn ?? spawn)(YTDLP_BIN(), args, { shell: false, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    } catch (e) {
      return reject(e);
    }
    let stdout = "";
    let stderr = "";
    let buf = "";
    let done = false;
    const kill = () => { try { child.kill("SIGKILL"); } catch { /* gone */ } };
    const timer = setTimeout(() => { if (!done) { kill(); stderr += "\nERROR: timed out"; } }, opts.timeoutMs);
    const onAbort = () => kill();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout!.on("data", (d: Buffer) => {
      const s = d.toString("utf8");
      if (stdout.length < 20_000_000) stdout += s; // JSON for very long videos can be large
      if (opts.onLine) {
        buf += s;
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) opts.onLine(line);
        }
      }
    });
    child.stderr!.on("data", (d: Buffer) => { if (stderr.length < 200_000) stderr += d.toString("utf8"); });
    child.on("error", (e: NodeJS.ErrnoException) => {
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      reject(e.code === "ENOENT" ? new ExtractorError("The media extractor (yt-dlp) isn't installed on the worker. Rebuild the worker image, or upload the original file.", "not_installed") : e);
    });
    child.on("close", (code) => {
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve({ stdout, stderr, code });
    });
  });
}

/** Metadata + the real format list, without downloading. */
export async function ytdlpInfo(rawUrl: string, opts: { signal?: AbortSignal; spawnFn?: Spawn } = {}): Promise<ExtractedInfo> {
  const { url, platform } = validateExtractorUrl(rawUrl);
  const r = await run(infoArgs(url), { timeoutMs: INFO_TIMEOUT_MS(), ...opts });
  if (opts.signal?.aborted) throw new ExtractorError("Canceled.", "transient");
  if (r.code !== 0) throw classifyFailure(r.stderr, platform);
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(r.stdout) as Record<string, unknown>;
  } catch {
    throw new ExtractorError("The extractor returned unreadable metadata.", "transient");
  }
  if (j._type === "playlist") throw new ExtractorError("This is a playlist or channel link. Paste the links of the individual videos.", "unsupported");
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const thumb = str(j.thumbnail);
  const formats = (Array.isArray(j.formats) ? j.formats : []).flatMap((f: Record<string, unknown>): ExtractedFormat[] => {
    const vcodec = str(f.vcodec), acodec = str(f.acodec);
    if ((!vcodec || vcodec === "none") && (!acodec || acodec === "none")) return []; // storyboards
    return [{
      id: String(f.format_id ?? ""), ext: String(f.ext ?? ""),
      width: num(f.width), height: num(f.height), fps: num(f.fps),
      vcodec: vcodec === "none" ? null : vcodec, acodec: acodec === "none" ? null : acodec,
      bitrateKbps: num(f.tbr), sizeBytes: num(f.filesize) ?? num(f.filesize_approx),
    }];
  });
  const liveStatus = str(j.live_status);
  return {
    id: str(j.id),
    title: str(j.title)?.slice(0, 300) ?? null,
    author: str(j.uploader) ?? str(j.channel),
    durationSec: num(j.duration),
    thumbnail: thumb && thumb.startsWith("https://") ? thumb : null,
    isLive: j.is_live === true || liveStatus === "is_live" || liveStatus === "is_upcoming",
    extractor: str(j.extractor_key) ?? str(j.extractor),
    formats,
  };
}

/**
 * Download one video with the chosen preset into a fresh temp dir. Returns the
 * produced file (the caller owns the directory and must remove it). If the
 * preset's formats aren't offered, retries once with the simplest selector.
 */
export async function ytdlpDownload(
  rawUrl: string,
  preset: ExtractorPreset,
  onProgress: (p: ExtractProgress) => void,
  opts: { signal?: AbortSignal; spawnFn?: Spawn } = {},
): Promise<{ dir: string; path: string; usedFallback: boolean }> {
  const { url, platform } = validateExtractorUrl(rawUrl);
  const dir = await mkdtemp(join(tmpdir(), "sfextract-"));
  try {
    for (const fallback of [false, true]) {
      let part = 1;
      let lastBytes = 0;
      const r = await run(downloadArgs(url, preset, dir, fallback), {
        timeoutMs: DOWNLOAD_TIMEOUT_MS(),
        ...opts,
        onLine: (line) => {
          const p = parseProgressLine(line);
          if (!p) return;
          if (p.bytes < lastBytes) part += 1; // a new stream started without a "finished" line
          lastBytes = p.bytes;
          onProgress({ bytes: p.bytes, total: p.total, speedBps: p.speedBps, etaSec: p.etaSec, part });
          if (p.finished) { part += 1; lastBytes = 0; } // next: the audio stream of a split format
        },
      });
      if (opts.signal?.aborted) throw new ExtractorError("Canceled.", "transient");
      if (r.code === 0) {
        const files = (await readdir(dir)).filter((f) => f.startsWith("media.") && !/\.(part|ytdl|temp)$/.test(f) && !/\.f\d+\./.test(f));
        const mp4 = files.find((f) => f.endsWith(".mp4")) ?? files[0];
        if (!mp4) throw new ExtractorError("The extractor finished but produced no file.", "transient");
        return { dir, path: join(dir, mp4), usedFallback: fallback };
      }
      const err = classifyFailure(r.stderr, platform);
      if (err.kind !== "format_unavailable" || fallback) throw err;
      for (const f of await readdir(dir)) await rm(join(dir, f), { force: true, recursive: true });
    }
    throw new ExtractorError("No downloadable format.", "format_unavailable");
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}
