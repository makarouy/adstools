/**
 * Video import per source, through processImportJob.
 *
 * MOCKED: the network (download), the Graph API and object storage are
 * injected fakes, and Prisma is an in-memory double. The downloaded bytes are
 * REAL video files (e2e/fixtures, made with ffmpeg) so signature detection and
 * duration probing run on genuine MP4/MOV/WebM data. Live downloads into real
 * storage are covered by the CI end-to-end test (e2e/run.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { encryptSecret } from "@socialflow/shared";
import { processImportJob, type ImportDeps } from "../src/processors/import.processor";
import { execFileSync } from "node:child_process";
import { probeMedia, makeThumbnail } from "../src/media-probe";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
const FIX = join(__dirname, "../../../e2e/fixtures");

type Profile = { provider: "FACEBOOK" | "INSTAGRAM"; providerProfileId: string; name: string; token?: string };

function makeFake(sourceUrl: string, profiles: Profile[] = []) {
  const asset: Record<string, any> = {
    id: "asset1", workspaceId: "ws1", fileName: "imported-video", status: "PROCESSING",
    sourceUrl, mimeType: "video/unknown", metadata: null,
  };
  const prisma = {
    mediaAsset: {
      findUnique: async () => asset,
      update: async ({ data }: any) => { Object.assign(asset, data); return asset; },
    },
    socialProfile: {
      findMany: async ({ where }: any) =>
        profiles
          .filter((p) => p.provider === where.socialAccount.provider)
          .map((p) => ({ providerProfileId: p.providerProfileId, name: p.name, metadata: p.token ? { tokenCiphertext: encryptSecret(p.token) } : {} })),
    },
  };
  return { prisma, asset };
}

function makeDeps(opts: {
  file?: string; // fixture to "download"
  bytes?: Buffer; // or raw bytes
  contentType?: string;
  graph?: (path: string, params: Record<string, string>, token: string) => unknown;
  oembed?: unknown;
}) {
  const calls = { downloads: [] as string[], uploads: [] as { key: string; type: string; size: number }[], graph: [] as string[] };
  const deps: ImportDeps = {
    async download(url, path) {
      calls.downloads.push(url);
      if (opts.file) await copyFile(join(FIX, opts.file), path);
      else await writeFile(path, opts.bytes ?? Buffer.alloc(0));
      return { contentType: opts.contentType ?? "video/mp4" };
    },
    async upload(key, _path, size, type) { calls.uploads.push({ key, type, size }); },
    async graph(path, params, token) {
      calls.graph.push(`${path}?${new URLSearchParams(params)} as ${token}`);
      if (!opts.graph) throw new Error("no graph");
      return opts.graph(path, params, token);
    },
    async fetchJson() {
      if (!opts.oembed) throw new Error("no oembed");
      return opts.oembed;
    },
  };
  return { deps, calls };
}

/* ---------------- direct files ---------------- */

for (const [file, mime, ext, duration] of [
  ["sample.mp4", "video/mp4", "mp4", 3],
  ["sample.mov", "video/quicktime", "mov", 2],
  ["sample.webm", "video/webm", "webm", null],
] as const) {
  test(`direct ${ext.toUpperCase()}: downloaded, signature-checked, stored, with format/size${duration ? "/duration" : ""}`, async () => {
    const f = makeFake(`https://cdn.example.com/clip.${ext}`);
    const d = makeDeps({ file, contentType: "application/octet-stream" });
    const r = await processImportJob(f.prisma as any, "asset1", d.deps);
    assert.equal(r.status, "ready");
    assert.equal(f.asset.status, "READY");
    assert.equal(f.asset.mimeType, mime, "type comes from the file's signature, not the server header");
    assert.equal(f.asset.metadata.format, ext);
    assert.equal(f.asset.metadata.durationSec, duration ?? undefined);
    assert.ok(Number(f.asset.sizeBytes) > 1000);
    assert.deepEqual(d.calls.uploads, [{ key: `workspaces/ws1/imports/asset1.${ext}`, type: mime, size: Number(f.asset.sizeBytes) }]);
  });
}

test("a .webm served as audio/webm (common server mislabel) is accepted by its real signature", async () => {
  const f = makeFake("https://cdn.example.com/clip.webm");
  const d = makeDeps({ file: "sample.webm", contentType: "audio/webm" });
  assert.equal((await processImportJob(f.prisma as any, "asset1", d.deps)).status, "ready");
  assert.equal(f.asset.mimeType, "video/webm");
});

test("a web page posing as a video is rejected (signature check)", async () => {
  const f = makeFake("https://example.com/watch.mp4");
  const d = makeDeps({ bytes: Buffer.from("<!doctype html><html>not a video</html>"), contentType: "video/mp4" });
  assert.equal((await processImportJob(f.prisma as any, "asset1", d.deps)).status, "failed");
  assert.match(f.asset.importError, /isn't a video or image file/);
  assert.equal(d.calls.uploads.length, 0, "nothing stored");
});

test("content that contradicts the server's declared type is rejected", async () => {
  const f = makeFake("https://example.com/x");
  const d = makeDeps({ file: "sample.mp4", contentType: "image/png" });
  assert.equal((await processImportJob(f.prisma as any, "asset1", d.deps)).status, "failed");
  assert.match(f.asset.importError, /doesn't match/);
});

test("an empty response is rejected", async () => {
  const f = makeFake("https://example.com/empty.mp4");
  const d = makeDeps({ bytes: Buffer.alloc(0) });
  assert.equal((await processImportJob(f.prisma as any, "asset1", d.deps)).status, "failed");
  assert.match(f.asset.importError, /empty/);
});

/* ---------------- Facebook (authorized via a connected Page) ---------------- */

test("Facebook video from a connected Page → fetched via Graph `source`, stored as a real file", async () => {
  const f = makeFake("https://www.facebook.com/MyPage/videos/1234567890123/", [
    { provider: "FACEBOOK", providerProfileId: "PAGE1", name: "My Page", token: "PAGE_TOKEN" },
  ]);
  const d = makeDeps({
    file: "sample.mp4",
    graph: (path) => {
      assert.equal(path, "1234567890123");
      return { source: "https://video.xx.fbcdn.net/v/abc.mp4", title: "Launch", length: 3.04, picture: "https://scontent/p.jpg", from: { id: "PAGE1", name: "My Page" } };
    },
  });
  const r = await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(r.status, "ready");
  assert.deepEqual(d.calls.downloads, ["https://video.xx.fbcdn.net/v/abc.mp4"]);
  assert.match(d.calls.graph[0]!, /as PAGE_TOKEN$/);
  assert.equal(f.asset.metadata.authorizedVia, "facebook_page:PAGE1");
  assert.equal(f.asset.metadata.title, "Launch");
  assert.equal(f.asset.metadata.durationSec, 3); // probed from the file itself
});

test("Facebook video NOT on a connected Page → UNSUPPORTED_SOURCE, nothing downloaded", async () => {
  const f = makeFake("https://www.facebook.com/watch/?v=9876543210987", [
    { provider: "FACEBOOK", providerProfileId: "PAGE1", name: "My Page", token: "PAGE_TOKEN" },
  ]);
  const d = makeDeps({ graph: () => { throw new Error("(#10) Application does not have permission"); } });
  assert.equal((await processImportJob(f.prisma as any, "asset1", d.deps)).status, "unsupported_source");
  assert.equal(f.asset.status, "UNSUPPORTED_SOURCE");
  assert.match(f.asset.importError, /isn't on a Facebook Page connected/);
  assert.equal(d.calls.downloads.length, 0);
});

test("Facebook link with no Page connected → UNSUPPORTED_SOURCE explaining how to enable it", async () => {
  const f = makeFake("https://www.facebook.com/reel/1234567890123");
  const d = makeDeps({});
  await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(f.asset.status, "UNSUPPORTED_SOURCE");
  assert.match(f.asset.importError, /Page connected to this workspace/);
  assert.equal(f.asset.metadata.needs, "permission", "connecting the Page would fix it → Permission Required + Retry");
});

test("fb.watch short link → UNSUPPORTED_SOURCE asking for the full address", async () => {
  const f = makeFake("https://fb.watch/abcDEF123/");
  await processImportJob(f.prisma as any, "asset1", makeDeps({}).deps);
  assert.equal(f.asset.status, "UNSUPPORTED_SOURCE");
  assert.match(f.asset.importError, /full facebook\.com/);
});

/* ---------------- Instagram (authorized via a connected IG account) ---------------- */

test("Instagram reel from a connected account → matched by shortcode, fetched via `media_url`", async () => {
  const f = makeFake("https://www.instagram.com/reel/C1a2B3c4D5e/?igsh=xyz", [
    { provider: "INSTAGRAM", providerProfileId: "IG1", name: "@brand", token: "PAGE_TOKEN" },
  ]);
  let pages = 0;
  const d = makeDeps({
    file: "sample.mp4",
    graph: (path, params) => {
      assert.equal(path, "IG1/media");
      pages++;
      if (!params.after) return { data: [{ id: "m0", shortcode: "OTHER0000" }], paging: { cursors: { after: "c1" }, next: "https://next" } };
      return { data: [{ id: "m1", shortcode: "C1a2B3c4D5e", media_type: "VIDEO", media_url: "https://scontent.cdninstagram.com/v/r.mp4", caption: "New drop\n#tags" }] };
    },
  });
  const r = await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(r.status, "ready");
  assert.equal(pages, 2, "follows pagination");
  assert.deepEqual(d.calls.downloads, ["https://scontent.cdninstagram.com/v/r.mp4"]);
  assert.equal(f.asset.metadata.authorizedVia, "instagram_account:IG1");
  assert.equal(f.asset.metadata.title, "New drop");
});

test("Instagram post not from a connected account → UNSUPPORTED_SOURCE", async () => {
  const f = makeFake("https://www.instagram.com/p/ZZZZZZZZZZZ/", [
    { provider: "INSTAGRAM", providerProfileId: "IG1", name: "@brand", token: "PAGE_TOKEN" },
  ]);
  const d = makeDeps({ graph: () => ({ data: [{ id: "m1", shortcode: "C1a2B3c4D5e" }] }) });
  await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(f.asset.status, "UNSUPPORTED_SOURCE");
  assert.match(f.asset.importError, /isn't from an Instagram account connected/);
  assert.equal(d.calls.downloads.length, 0);
});

/* ---------------- platforms with no authorized file access ---------------- */

for (const [name, url, expect] of [
  ["YouTube", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", /YouTube's API doesn't provide video files/],
  ["TikTok", "https://www.tiktok.com/@user/video/7300000000000000000", /TikTok's APIs don't provide video files/],
  ["Threads", "https://www.threads.net/@user/post/C9xyz", /Threads accounts can't be connected/],
  ["CapCut", "https://www.capcut.com/template-detail/123", /CapCut has no public API/],
] as const) {
  test(`${name} link → UNSUPPORTED_SOURCE with the reason; metadata only, never downloaded`, async () => {
    const f = makeFake(url);
    const d = makeDeps({ oembed: { title: "Public title", thumbnail_url: "https://img/thumb.jpg", author_name: "someone" } });
    const r = await processImportJob(f.prisma as any, "asset1", d.deps);
    assert.equal(r.status, "unsupported_source");
    assert.equal(f.asset.status, "UNSUPPORTED_SOURCE");
    assert.match(f.asset.importError, expect);
    assert.equal(d.calls.downloads.length, 0, "no download attempted");
    assert.equal(d.calls.uploads.length, 0, "nothing stored");
    if (name === "YouTube" || name === "TikTok") assert.equal(f.asset.metadata.title, "Public title");
  });
}

test("transient direct-download failure stays PROCESSING and succeeds on a later BullMQ retry", async () => {
  const f = makeFake("https://cdn.example.com/clip.mp4");
  const d = makeDeps({ file: "sample.mp4" });
  const download = d.deps.download;
  d.deps.download = async () => { throw new Error("temporary CDN timeout"); };

  await assert.rejects(
    processImportJob(f.prisma as any, "asset1", d.deps, { attemptsMade: 0, maxAttempts: 3 }),
    /temporary CDN timeout/,
  );
  assert.equal(f.asset.status, "PROCESSING");
  assert.match(f.asset.importError, /temporary CDN timeout/);
  assert.equal(d.calls.uploads.length, 0);

  d.deps.download = download;
  const retried = await processImportJob(f.prisma as any, "asset1", d.deps, { attemptsMade: 1, maxAttempts: 3 });
  assert.equal(retried.status, "ready");
  assert.equal(f.asset.status, "READY");
  assert.equal(d.calls.uploads.length, 1);
});

test("final direct-download failure marks the import FAILED instead of retrying forever", async () => {
  const f = makeFake("https://cdn.example.com/clip.mp4");
  const d = makeDeps({});
  d.deps.download = async () => { throw new Error("permanent CDN failure"); };

  const result = await processImportJob(f.prisma as any, "asset1", d.deps, { attemptsMade: 2, maxAttempts: 3 });
  assert.equal(result.status, "failed");
  assert.equal(f.asset.status, "FAILED");
  assert.match(f.asset.importError, /permanent CDN failure/);
});

test("re-running an import that already finished is a no-op", async () => {
  const f = makeFake("https://cdn.example.com/clip.mp4");
  f.asset.status = "UNSUPPORTED_SOURCE";
  const d = makeDeps({ file: "sample.mp4" });
  assert.equal((await processImportJob(f.prisma as any, "asset1", d.deps)).status, "skipped");
  assert.equal(d.calls.downloads.length, 0);
});

test("progress and stages are recorded while importing; bookkeeping (jobId, retries) survives", async () => {
  const f = makeFake("https://cdn.example.com/clip.mp4");
  f.asset.metadata = { jobId: "import_x", retries: 1, inputUrl: "https://cdn.example.com/clip.mp4#t=1" };
  const stages: string[] = [];
  const update = f.prisma.mediaAsset.update;
  f.prisma.mediaAsset.update = async (a: any) => { if (a.data.metadata?.stage) stages.push(a.data.metadata.stage); return update(a); };
  const d = makeDeps({ file: "sample.mp4", contentType: "video/mp4" });
  await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(f.asset.status, "READY");
  assert.deepEqual(stages.filter((x, i) => stages.indexOf(x) === i), ["resolving", "downloading", "verifying", "uploading", "done"]);
  assert.equal(f.asset.metadata.jobId, "import_x");
  assert.equal(f.asset.metadata.retries, 1);
  assert.match(f.asset.metadata.sha256, /^[0-9a-f]{64}$/);
});

test("a private Google Drive file fails at once with how to share it (no pointless retries)", async () => {
  const { DownloadError } = await import("../src/net/safe-fetch");
  const f = makeFake("https://drive.google.com/file/d/ABC123/view");
  const deps: any = { ...makeDeps({}).deps, download: async () => { throw new DownloadError("Unsupported content type: text/html", 200, "text/html"); } };
  const r = await processImportJob(f.prisma as any, "asset1", deps, { attemptsMade: 0, maxAttempts: 3 });
  assert.equal(r.status, "failed");
  assert.equal(f.asset.status, "FAILED");
  assert.match(f.asset.importError, /Anyone with the link/);
});

test("a server error (5xx) is retried by BullMQ, not failed", async () => {
  const { DownloadError } = await import("../src/net/safe-fetch");
  const f = makeFake("https://cdn.example.com/clip.mp4");
  const deps: any = { ...makeDeps({}).deps, download: async () => { throw new DownloadError("Remote returned HTTP 503", 503); } };
  await assert.rejects(processImportJob(f.prisma as any, "asset1", deps, { attemptsMade: 0, maxAttempts: 3 }), /503/);
  assert.equal(f.asset.status, "PROCESSING");
  assert.equal(f.asset.metadata.stage, "waiting_retry");
});

/* ---- Facebook public Page videos (Page Public Content Access) ---- */
function withPpca<T>(fn: () => Promise<T>): Promise<T> {
  process.env.META_PAGE_PUBLIC_CONTENT_ACCESS = "yes";
  return fn().finally(() => { delete process.env.META_PAGE_PUBLIC_CONTENT_ACCESS; });
}
function withUserToken(f: ReturnType<typeof makeFake>, token = "USER_TOKEN") {
  (f.prisma as any).socialAccount = { findMany: async () => [{ tokenCiphertext: encryptSecret(token) }] };
}

test("PPCA: public Page video imported when Meta returns its file; marked as authorized via PPCA", () => withPpca(async () => {
  const f = makeFake("https://www.facebook.com/somebrand/videos/1234567890123/");
  withUserToken(f);
  const d = makeDeps({ file: "sample.mp4", graph: (path, params, token) => {
    assert.equal(path, "1234567890123");
    assert.equal(token, "USER_TOKEN");
    assert.match(params.fields!, /^source,/);
    return { source: "https://video.xx.fbcdn.net/v/clip.mp4", title: "Public clip", from: { id: "99", name: "Some Brand" }, length: 3.05 };
  } });
  await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(f.asset.status, "READY");
  assert.equal(f.asset.metadata.authorizedVia, "page_public_content_access");
  assert.equal(f.asset.metadata.author, "Some Brand");
  assert.deepEqual(d.calls.downloads, ["https://video.xx.fbcdn.net/v/clip.mp4"]);
}));

test("PPCA: Meta returns details but no file → Requires original file; nothing downloaded", () => withPpca(async () => {
  const f = makeFake("https://www.facebook.com/somebrand/videos/1234567890123/");
  withUserToken(f);
  const d = makeDeps({ graph: () => ({ title: "x", from: { id: "1", name: "B" } }) });
  await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(f.asset.status, "UNSUPPORTED_SOURCE");
  assert.equal(f.asset.metadata.needs, "original_file");
  assert.equal(d.calls.downloads.length, 0);
}));

test("PPCA: Meta permission error → Permission required with the reason", () => withPpca(async () => {
  const f = makeFake("https://www.facebook.com/somebrand/videos/1234567890123/");
  withUserToken(f);
  const d = makeDeps({ graph: () => { throw Object.assign(new Error("(#10) Requires Page Public Content Access"), { code: 10 }); } });
  await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(f.asset.metadata.needs, "permission");
  assert.match(f.asset.importError, /Page Public Content Access/);
}));

test("PPCA: video doesn't exist → Unavailable", () => withPpca(async () => {
  const f = makeFake("https://www.facebook.com/somebrand/videos/1234567890123/");
  withUserToken(f);
  const d = makeDeps({ graph: () => { throw Object.assign(new Error("Object with ID does not exist"), { code: 100, subcode: 33 }); } });
  await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(f.asset.metadata.needs, "unavailable");
}));

test("without the PPCA setting, a non-connected Page video is never requested with a user token", async () => {
  const f = makeFake("https://www.facebook.com/somebrand/videos/1234567890123/");
  withUserToken(f);
  const d = makeDeps({ graph: () => { throw new Error("must not be called"); } });
  await processImportJob(f.prisma as any, "asset1", d.deps);
  assert.equal(f.asset.status, "UNSUPPORTED_SOURCE");
  assert.equal(d.calls.graph.length, 0);
});

test("YouTube oEmbed 404 → Unavailable (deleted/private), metadata only", async () => {
  const { DownloadError } = await import("../src/net/safe-fetch");
  const f = makeFake("https://youtu.be/dQw4w9WgXcQ");
  const d: any = { ...makeDeps({}).deps, fetchJson: async () => { throw new DownloadError("oEmbed returned HTTP 404", 404); } };
  await processImportJob(f.prisma as any, "asset1", d);
  assert.equal(f.asset.status, "UNSUPPORTED_SOURCE");
  assert.equal(f.asset.metadata.needs, "unavailable");
});

/* ---- media processing: ffprobe metadata, ffmpeg poster frame, storage verification ---- */
const HAVE_FFMPEG = (() => { try { execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

for (const [file, mime] of [["sample.mp4", "video/mp4"], ["sample.mov", "video/quicktime"], ["sample.webm", "video/webm"]] as const) {
  test(`${file}: real ffprobe gives duration + resolution; ffmpeg makes a poster frame that is stored`, { skip: !HAVE_FFMPEG && "ffmpeg/ffprobe not installed" }, async () => {
    const f = makeFake(`https://cdn.example.com/${file}`);
    const base = makeDeps({ file, contentType: mime });
    const verified: string[] = [];
    const deps = { ...base.deps, probe: probeMedia, thumbnail: makeThumbnail, verifyStored: async (key: string) => { verified.push(key); } };
    await processImportJob(f.prisma as any, "asset1", deps);
    assert.equal(f.asset.status, "READY", f.asset.importError);
    assert.ok(f.asset.metadata.width > 0 && f.asset.metadata.height > 0, `resolution ${f.asset.metadata.width}x${f.asset.metadata.height}`);
    assert.ok(f.asset.metadata.durationSec > 0, `duration ${f.asset.metadata.durationSec}`);
    assert.match(f.asset.metadata.thumbnailKey, /\.thumb\.jpg$/);
    const thumbUpload = base.calls.uploads.find((u) => u.key.endsWith(".thumb.jpg"));
    assert.ok(thumbUpload && thumbUpload.type === "image/jpeg" && thumbUpload.size > 0, "poster frame uploaded");
    assert.deepEqual(verified, [`workspaces/ws1/imports/asset1.${file.split(".")[1]}`], "the stored video was verified");
  });
}

test("storage verification failure after upload is retried, not reported as success", async () => {
  const f = makeFake("https://cdn.example.com/sample.mp4");
  const deps = { ...makeDeps({ file: "sample.mp4" }).deps, verifyStored: async () => { throw new Error("Storage check failed after upload (HTTP 404, ? of 9 bytes)"); } };
  await assert.rejects(processImportJob(f.prisma as any, "asset1", deps, { attemptsMade: 0, maxAttempts: 3 }), /Storage check failed/);
  assert.equal(f.asset.status, "PROCESSING");
});

test("probe missing (no ffprobe) → built-in MP4 duration still used; no thumbnail, import succeeds", async () => {
  const f = makeFake("https://cdn.example.com/sample.mp4");
  const deps = { ...makeDeps({ file: "sample.mp4" }).deps, probe: async () => null, thumbnail: async () => false };
  await processImportJob(f.prisma as any, "asset1", deps);
  assert.equal(f.asset.status, "READY");
  assert.equal(f.asset.metadata.durationSec, 3);
  assert.equal(f.asset.metadata.thumbnailKey, undefined);
});
