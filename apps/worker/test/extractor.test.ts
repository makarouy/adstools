/**
 * Media extractor (yt-dlp) — unit tests and the full import pipeline.
 *
 * MOCKED: yt-dlp itself. test/fixtures/fake-ytdlp.mjs stands in for the binary
 * (no network, no real third-party videos); it prints yt-dlp-style JSON,
 * progress lines and errors, records its argv, and "downloads" a real local
 * video fixture. Storage and Prisma are in-memory fakes. ffmpeg/ffprobe are
 * real where installed (conversion test is skipped without them).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ExtractorError, classifyFailure, downloadArgs, formatArgs, infoArgs, parseProgressLine, sanitizeMessage,
  validateExtractorUrl, ytdlpDownload, ytdlpInfo,
} from "../src/extractors/ytdlp";
import { processImportJob, type ImportDeps } from "../src/processors/import.processor";
import { convertToH264Mp4, probeMedia } from "../src/media-probe";

const FAKE = join(__dirname, "fixtures/fake-ytdlp.mjs");
const FIX = join(__dirname, "../../../e2e/fixtures");
const HAVE_FFMPEG = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
process.env.YTDLP_PATH = FAKE;
process.env.IMPORT_PROGRESS_INTERVAL_MS = "0"; // save every progress line (the fake prints them instantly)
process.env.FAKE_YTDLP_SOURCE = join(FIX, "sample.mp4");
const work = mkdtempSync(join(tmpdir(), "sfxtest-"));
const LOG = join(work, "argv.log");
process.env.FAKE_YTDLP_LOG = LOG;
const loggedArgs = (): string[][] => { try { return readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const withMode = async <T>(mode: string, fn: () => Promise<T>): Promise<T> => {
  process.env.FAKE_YTDLP_MODE = mode;
  writeFileSync(LOG, "");
  try { return await fn(); } finally { process.env.FAKE_YTDLP_MODE = "ok"; }
};
const extractDirs = () => readdirSync(tmpdir()).filter((d) => d.startsWith("sfextract-")).length;

/* ---------------- URL validation ---------------- */

test("URL validation: only single YouTube/Facebook videos; canonical YouTube URL; hostile input refused", () => {
  assert.deepEqual(validateExtractorUrl("https://youtu.be/dQw4w9WgXcQ?si=x&list=PL1"), { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", platform: "youtube" });
  assert.equal(validateExtractorUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ").url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(validateExtractorUrl("http://m.youtube.com/watch?v=dQw4w9WgXcQ").url, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(validateExtractorUrl("https://www.facebook.com/watch/?v=1234567890123").platform, "facebook");
  assert.equal(validateExtractorUrl("https://www.facebook.com/reel/1234567890123").platform, "facebook");
  assert.equal(validateExtractorUrl("https://www.facebook.com/brand/videos/1234567890123/").platform, "facebook");
  for (const bad of [
    "https://www.youtube.com/playlist?list=PL123", // playlists: paste single videos
    "https://www.youtube.com/@channel",
    "https://www.facebook.com/brand", // a profile, not a video
    "https://evil.example.com/watch?v=dQw4w9WgXcQ",
    "http://127.0.0.1/watch?v=dQw4w9WgXcQ",
    "https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ",
    "file:///etc/passwd",
    "--exec=touch /tmp/x",
    "https://www.youtube.com.evil.com/watch?v=dQw4w9WgXcQ",
  ]) {
    assert.throws(() => validateExtractorUrl(bad), ExtractorError, bad);
  }
});

/* ---------------- arguments ---------------- */

test("arguments: hardened flags, URL last after `--`, no cookies/login/impersonation, both presets end as MP4", () => {
  const a = downloadArgs("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "mp4-1080", "/tmp/x");
  assert.equal(a[a.length - 1], "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(a[a.length - 2], "--");
  for (const f of ["--ignore-config", "--no-plugin-dirs", "--no-cookies", "--no-cookies-from-browser", "--no-remote-components", "--no-playlist", "--no-exec", "--no-batch-file", "--restrict-filenames"]) {
    assert.ok(a.includes(f), f);
  }
  assert.equal(a[a.indexOf("--use-extractors") + 1], "youtube,facebook,facebook:reel", "never the generic extractor");
  assert.equal(a[a.indexOf("--paths") + 1], "/tmp/x");
  assert.ok(!a.some((x) => /^--(cookies|username|password|impersonate|proxy|exec)$/.test(x) || /^--cookies-from-browser$/.test(x)));
  assert.ok(a.includes("--max-filesize"));
  for (const preset of ["mp4-1080", "best"] as const) {
    const f = formatArgs(preset);
    assert.equal(f[f.indexOf("--merge-output-format") + 1], "mp4");
    assert.equal(f[f.indexOf("--remux-video") + 1], "mp4");
  }
  assert.match(formatArgs("mp4-1080")[1]!, /height<=1080\]\[vcodec\^=avc1\]/, "H.264 ≤1080p first");
  assert.match(formatArgs("best")[1]!, /^bv\*\+ba\/b$/);
  const i = infoArgs("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.ok(i.includes("--dump-single-json") && i.includes("--skip-download") && i[i.length - 2] === "--");
});

test("progress lines: bytes, total (or estimate), speed, ETA; NA values are null", () => {
  assert.deepEqual(parseProgressLine("SFPROG 500 1000 NA 250000.5 2 downloading"), { bytes: 500, total: 1000, speedBps: 250001, etaSec: 2, finished: false });
  assert.deepEqual(parseProgressLine("SFPROG 10 NA 2000.0 NA NA downloading"), { bytes: 10, total: 2000, speedBps: null, etaSec: null, finished: false });
  assert.equal(parseProgressLine("SFPROG 1000 1000 NA 1 0 finished")?.finished, true);
  assert.equal(parseProgressLine("[youtube] abc: Downloading webpage"), null);
  assert.equal(parseProgressLine("SFPROG NA NA NA NA NA downloading"), null);
});

test("failures map to precise reasons; nothing tries to get around sign-in or bot checks", () => {
  const k = (line: string) => classifyFailure(`ERROR: [youtube] abc: ${line}`).kind;
  assert.equal(k("Private video. Sign in if you've been granted access to this video"), "permission");
  assert.equal(k("Join this channel to get access to members-only content like this video"), "permission");
  assert.equal(k("Sign in to confirm your age. This video may be inappropriate for some users."), "permission");
  assert.equal(k("Sign in to confirm you’re not a bot. Use --cookies-from-browser"), "rate_limited");
  assert.match(classifyFailure("ERROR: [youtube] abc: Sign in to confirm you're not a bot").message, /doesn't sign in or bypass/);
  assert.equal(k("Video unavailable. This video has been removed by the uploader"), "unavailable");
  assert.equal(k("This live event will begin in 3 hours."), "live");
  assert.equal(k("Requested format is not available. Use --list-formats"), "format_unavailable");
  assert.equal(k("Unable to download webpage: HTTP Error 429: Too Many Requests"), "rate_limited");
  assert.equal(k("Unsupported URL: https://www.youtube.com/feed"), "unsupported");
  assert.equal(k("Connection reset by peer"), "transient");
  assert.equal(classifyFailure("ERROR: x: Private video", "facebook").message.includes("Facebook"), true);
  assert.equal(new ExtractorError("x", "rate_limited").retryable, true);
  assert.equal(new ExtractorError("x", "permission").retryable, false);
});

test("messages never carry signed URLs or local paths", () => {
  const m = sanitizeMessage("failed https://rr3---sn.googlevideo.com/videoplayback?sig=SECRET&expire=1 at /tmp/sfextract-abc/media.f137.mp4");
  assert.ok(!m.includes("SECRET") && !m.includes("/tmp/"), m);
  assert.match(m, /rr3---sn\.googlevideo\.com/);
});

/* ---------------- the binary (fake), end to end ---------------- */

test("info: metadata, duration, https thumbnail and the real format list (storyboards dropped)", async () => {
  const info = await withMode("ok", () => ytdlpInfo("https://youtu.be/dQw4w9WgXcQ"));
  assert.equal(info.title, "Launch teaser");
  assert.equal(info.author, "Brand Channel");
  assert.equal(info.durationSec, 3);
  assert.equal(info.thumbnail, "https://i.ytimg.com/vi/abc/maxresdefault.jpg");
  assert.deepEqual(info.formats.map((f) => f.id), ["137", "248", "313", "140"]);
  assert.equal(info.formats.find((f) => f.id === "140")?.vcodec, null);
  assert.equal(loggedArgs()[0]!.at(-1), "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "yt-dlp got the canonical URL, last");
  await assert.rejects(withMode("playlist", () => ytdlpInfo("https://youtu.be/dQw4w9WgXcQ")), /playlist/);
  await assert.rejects(withMode("private", () => ytdlpInfo("https://youtu.be/dQw4w9WgXcQ")), (e: ExtractorError) => e.kind === "permission");
});

test("download: progress (both streams, speed, ETA), file returned; format fallback retried once", async () => {
  const seen: { part: number; speedBps: number | null; etaSec: number | null; bytes: number }[] = [];
  const out = await withMode("ok", () => ytdlpDownload("https://youtu.be/dQw4w9WgXcQ", "best", (p) => seen.push(p)));
  assert.ok(out.path.endsWith("media.mp4") && !out.usedFallback);
  assert.ok(seen.some((p) => p.part === 1 && p.speedBps === 250001 && p.etaSec === 2), JSON.stringify(seen));
  assert.ok(seen.some((p) => p.part === 2), "audio stream reported as part 2");
  rmSync(out.dir, { recursive: true, force: true });

  const fb = await withMode("format", () => ytdlpDownload("https://youtu.be/dQw4w9WgXcQ", "mp4-1080", () => {}));
  assert.equal(fb.usedFallback, true);
  const runs = loggedArgs();
  assert.equal(runs.length, 2, "first try + fallback");
  assert.equal(runs[1]![runs[1]!.indexOf("-f") + 1], "bv*+ba/b");
  rmSync(fb.dir, { recursive: true, force: true });

  const before = extractDirs();
  await assert.rejects(withMode("unavailable", () => ytdlpDownload("https://youtu.be/dQw4w9WgXcQ", "best", () => {})), (e: ExtractorError) => e.kind === "unavailable");
  assert.equal(extractDirs(), before, "temp dir removed after a failure");
});

test("not installed: a clear, permanent reason", async () => {
  const prev = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = join(work, "no-such-yt-dlp");
  try {
    await assert.rejects(ytdlpInfo("https://youtu.be/dQw4w9WgXcQ"), (e: ExtractorError) => e.kind === "not_installed");
  } finally {
    process.env.YTDLP_PATH = prev;
  }
});

/* ---------------- full pipeline: processImportJob ---------------- */

function fakePrisma(sourceUrl: string, metadata: Record<string, unknown> = {}) {
  const asset: Record<string, any> = { id: "a1", workspaceId: "ws1", fileName: "imported-video", status: "PROCESSING", sourceUrl, mimeType: "video/unknown", metadata };
  const history: Record<string, any>[] = [];
  const prisma = {
    mediaAsset: {
      findUnique: async () => asset,
      findFirst: async () => null,
      update: async ({ data }: any) => { Object.assign(asset, data); history.push(JSON.parse(JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? Number(v) : v)))); return asset; },
    },
    socialProfile: { findMany: async () => [] },
    workspaceSetting: { findUnique: async () => null },
    appSetting: { findUnique: async () => null, findMany: async () => [] },
  };
  return { prisma, asset, history };
}

function deps(extra: Partial<ImportDeps> = {}) {
  const stored: { key: string; size: number; type: string }[] = [];
  const d: ImportDeps = {
    async download() { throw new Error("plain download must not be used for YouTube/Facebook"); },
    async upload(key, _p, size, type) { stored.push({ key, size, type }); },
    async graph() { throw new Error("no graph"); },
    async fetchJson() { throw new Error("offline"); },
    async verifyStored(key, size) { if (!stored.some((s) => s.key === key && s.size === size)) throw new Error("not stored"); },
    extractInfo: (u) => ytdlpInfo(u),
    extract: (u, p, on, signal) => ytdlpDownload(u, p, on, { signal }),
    probe: HAVE_FFMPEG ? (p) => probeMedia(p) : undefined,
    toH264: (i, o) => convertToH264Mp4(i, o),
    ...extra,
  };
  return { d, stored };
}

test("pipeline: YouTube → metadata + formats → download → verified upload → READY with real file facts", async () => {
  const { prisma, asset, history } = fakePrisma("https://www.youtube.com/watch?v=dQw4w9WgXcQ", { formatId: "best", jobId: "j1" });
  const { d, stored } = deps();
  const r = await withMode("ok", () => processImportJob(prisma as any, "a1", d));
  assert.equal(r.status, "ready", asset.importError);
  assert.equal(asset.status, "READY");
  assert.equal(asset.mimeType, "video/mp4");
  assert.equal(asset.objectKey, "workspaces/ws1/imports/a1.mp4");
  assert.ok(stored.some((s) => s.key === asset.objectKey && s.size === Number(asset.sizeBytes)), "the stored size matches the row");
  const m = asset.metadata;
  assert.equal(m.title, "Launch teaser");
  assert.equal(m.authorizedVia, "extractor");
  assert.equal(m.formatId, "best");
  assert.equal(m.sourceMaxHeight, 2160);
  assert.deepEqual(m.availableFormats.map((f: any) => `${f.height}${f.vcodec}`), ["2160vp9", "1080avc1", "1080vp9"]);
  assert.equal(m.jobId, "j1", "bookkeeping survives");
  const prog = history.map((h) => h.metadata?.progress).filter((p) => p && p.speedBps);
  assert.ok(prog.length >= 1 && typeof prog[0].etaSec === "number", `progress with speed/ETA saved: ${JSON.stringify(prog)}`);
});

test("pipeline: private video → Permission required; bot check → retried, never bypassed; removed → Unavailable", async () => {
  for (const [mode, want] of [["private", "permission"], ["unavailable", "unavailable"]] as const) {
    const { prisma, asset } = fakePrisma("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    const r = await withMode(mode, () => processImportJob(prisma as any, "a1", deps().d));
    assert.equal(r.status, "unsupported_source");
    assert.equal(asset.status, "UNSUPPORTED_SOURCE");
    assert.equal(asset.metadata.needs, want);
  }
  const { prisma, asset } = fakePrisma("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await assert.rejects(withMode("bot", () => processImportJob(prisma as any, "a1", deps().d, { attemptsMade: 0, maxAttempts: 3 })));
  assert.equal(asset.status, "PROCESSING", "kept for BullMQ's backoff retry");
  assert.equal(asset.metadata.stage, "waiting_retry");
  const last = await withMode("bot", () => processImportJob(prisma as any, "a1", deps().d, { attemptsMade: 2, maxAttempts: 3 }));
  assert.equal(last.status, "failed");
  assert.match(asset.importError, /doesn't sign in or bypass/);
  const args = loggedArgs().flat();
  assert.ok(!args.includes("--cookies") && !args.includes("--cookies-from-browser"), "no cookies were ever passed");
});

test("pipeline: Facebook — extractor first; when it can't read the video, the Graph API (connected Page) is tried", async () => {
  const { prisma, asset } = fakePrisma("https://www.facebook.com/brand/videos/1234567890123/");
  let graphCalls = 0;
  const { d } = deps({ async graph() { graphCalls++; throw new Error("no page"); } });
  const r = await withMode("ok", () => processImportJob(prisma as any, "a1", d));
  assert.equal(r.status, "ready", asset.importError);
  assert.equal(graphCalls, 0, "the extractor read it; Graph not needed");

  const f2 = fakePrisma("https://www.facebook.com/brand/videos/1234567890123/");
  const r2 = await withMode("private", () => processImportJob(f2.prisma as any, "a1", deps().d));
  assert.equal(r2.status, "unsupported_source");
  assert.equal(f2.asset.metadata.needs, "permission", "the extractor's reason is reported after the Graph fallback found nothing");
});

test("pipeline: a storage size mismatch is never COMPLETED", async () => {
  const { prisma, asset } = fakePrisma("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  const { d } = deps({ async verifyStored() { throw new Error("Storage check failed after upload (HTTP 200, 10 of 99 bytes)"); } });
  const r = await withMode("ok", () => processImportJob(prisma as any, "a1", d));
  assert.equal(r.status, "failed");
  assert.notEqual(asset.status, "READY");
  assert.match(asset.importError, /Storage check failed/);
});

test("pipeline: cancel stops yt-dlp, writes nothing, and removes temp files", async () => {
  const { prisma, asset } = fakePrisma("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  const before = extractDirs();
  const t0 = Date.now();
  setTimeout(() => { asset.metadata = { ...asset.metadata, canceled: true }; }, 700);
  const r = await withMode("slow", () => processImportJob(prisma as any, "a1", deps().d));
  assert.equal(r.status, "canceled");
  assert.ok(Date.now() - t0 < 10_000, "stopped well before the 30 s fake download ended");
  assert.notEqual(asset.status, "READY");
  assert.equal(extractDirs(), before, "temp dir removed");
});

test("pipeline: MP4 up to 1080p converts VP9 to H.264 with ffmpeg", { skip: !HAVE_FFMPEG && "ffmpeg not installed" }, async () => {
  const vp9 = join(work, "vp9.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25", "-f", "lavfi", "-i", "sine=d=2", "-t", "2", "-c:v", "libvpx-vp9", "-c:a", "libopus", "-f", "mp4", vp9]);
  const prev = process.env.FAKE_YTDLP_SOURCE;
  process.env.FAKE_YTDLP_SOURCE = vp9;
  try {
    const { prisma, asset } = fakePrisma("https://www.youtube.com/watch?v=dQw4w9WgXcQ", { formatId: "mp4-1080" });
    const r = await withMode("ok", () => processImportJob(prisma as any, "a1", deps().d));
    assert.equal(r.status, "ready", asset.importError);
    assert.equal(asset.metadata.videoCodec, "h264");
    assert.equal(asset.metadata.converted, "vp9 → h264");
    assert.equal(asset.metadata.audioCodec, "aac");
  } finally {
    process.env.FAKE_YTDLP_SOURCE = prev;
  }
});

test.after(() => rmSync(work, { recursive: true, force: true }));
