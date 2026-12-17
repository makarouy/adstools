/** X, Reddit, Pinterest adapters; short links; formats; Dropbox/Drive folders. Provider responses are mocked. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectSource, parseDashManifest, bestFormat, publicFormats, qualityLabel, type SourceContext } from "../src/media-sources";
import { classifyUrl, detectPlatform, xPostId, redditPostId, isShortLink, acceptShortLinkTarget, isCloudFolderLink } from "../src/url-import";

test("detection: X, Reddit, Pinterest, short links; look-alikes rejected", () => {
  assert.equal(detectPlatform("x.com"), "x");
  assert.equal(detectPlatform("mobile.twitter.com"), "x");
  assert.equal(detectPlatform("old.reddit.com"), "reddit");
  assert.equal(detectPlatform("redd.it"), "reddit");
  assert.equal(detectPlatform("pin.it"), "pinterest");
  assert.equal(detectPlatform("www.pinterest.co.uk"), "pinterest");
  assert.equal(detectPlatform("notx.com"), null);
  assert.equal(detectPlatform("fakereddit.com"), null);
  assert.equal(xPostId("https://x.com/nasa/status/1790000000000000001?s=20"), "1790000000000000001");
  assert.equal(redditPostId("https://www.reddit.com/r/videos/comments/1abcde/some_title/"), "1abcde");
  assert.equal(redditPostId("https://redd.it/1abcde"), "1abcde");
  for (const u of ["https://fb.watch/abc/", "https://vm.tiktok.com/ZMx/", "https://vt.tiktok.com/ZSx/", "https://pin.it/3xYz", "https://www.reddit.com/r/videos/s/AbCdEf"]) assert.ok(isShortLink(u), u);
  assert.equal(isShortLink("https://www.facebook.com/x/videos/123456"), false);
});

test("short-link targets must stay on the same platform", () => {
  assert.equal(acceptShortLinkTarget("https://fb.watch/abc/", "https://www.facebook.com/brand/videos/1234567890123/"), "https://www.facebook.com/brand/videos/1234567890123/");
  assert.equal(acceptShortLinkTarget("https://fb.watch/abc/", "http://169.254.169.254/latest"), null);
  assert.equal(acceptShortLinkTarget("https://vm.tiktok.com/x/", "https://evil.example/tiktok.com"), null);
  assert.equal(acceptShortLinkTarget("https://vm.tiktok.com/x/", "javascript:alert(1)"), null);
});

test("Dropbox/Drive folder links are not files", () => {
  assert.ok(isCloudFolderLink("https://www.dropbox.com/scl/fo/abc/xyz?rlkey=1&dl=0"));
  assert.ok(isCloudFolderLink("https://drive.google.com/drive/folders/1AbC"));
  const c = classifyUrl("https://www.dropbox.com/scl/fo/abc/xyz?rlkey=1&dl=0");
  assert.equal(c.access, "none");
  assert.match(c.reason!, /folder/);
  const f = classifyUrl("https://www.dropbox.com/scl/fi/abc/clip.mp4?rlkey=KEY&dl=0");
  assert.match(f.fetchUrl, /rlkey=KEY/);
  assert.match(f.fetchUrl, /dl=1/);
});

const xBody = {
  data: { text: "Launch day\nmore text" },
  includes: {
    users: [{ name: "NASA", username: "NASA" }],
    media: [{ type: "video", duration_ms: 12000, preview_image_url: "https://pbs.twimg.com/p.jpg", variants: [
      { content_type: "application/x-mpegURL", url: "https://video.twimg.com/a.m3u8" },
      { content_type: "video/mp4", bit_rate: 2176000, url: "https://video.twimg.com/ext_tw_video/1/pu/vid/1280x720/hd.mp4?tag=12" },
      { content_type: "video/mp4", bit_rate: 632000, url: "https://video.twimg.com/ext_tw_video/1/pu/vid/480x270/sd.mp4?tag=12" },
    ] }],
  },
};

test("X: API v2 variants become real formats (MP4 only; HLS excluded); size estimated from bitrate", async () => {
  const calls: { u: string; h?: Record<string, string> }[] = [];
  const ctx: SourceContext = { xBearerToken: "BT", fetchJson: async (u, init) => { calls.push({ u, h: init?.headers }); return xBody; } };
  const r = await inspectSource("https://twitter.com/nasa/status/1790000000000000001?s=20", ctx);
  assert.equal(r.source, "x");
  assert.equal(calls[0]!.h!.Authorization, "Bearer BT");
  assert.match(calls[0]!.u, /^https:\/\/api\.x\.com\/2\/tweets\/1790000000000000001\?/);
  assert.equal(r.access.access, "platform_api");
  assert.deepEqual(r.formats.map((f) => [f.label, f.width, f.height, f.estimatedSizeBytes]), [["720p (HD)", 1280, 720, 3264000], ["270p (SD)", 480, 270, 948000]]);
  assert.deepEqual([r.metadata.title, r.metadata.author, r.metadata.durationSec], ["Launch day", "NASA (@NASA)", 12]);
  assert.equal(bestFormat(r.formats)!.id, "mp4-2176000");
  assert.ok(publicFormats(r.formats).every((f) => !("url" in f)), "CDN URLs are not sent to browsers");
});

test("X without a token: original file required, nothing requested; deleted post → unavailable", async () => {
  let calls = 0;
  const none = await inspectSource("https://x.com/a/status/1790000000000000001", { fetchJson: async () => { calls++; return {}; } });
  assert.equal(none.access.access, "original_file");
  assert.equal(calls, 0);
  const gone = await inspectSource("https://x.com/a/status/1790000000000000001", { xBearerToken: "T", fetchJson: async () => ({ errors: [{ type: "https://api.x.com/2/problems/resource-not-found" }] }) });
  assert.equal(gone.access.access, "unavailable");
});

const MPD = `<?xml version="1.0"?><MPD><Period>
<AdaptationSet contentType="video"><Representation id="1" bandwidth="2400000" width="1280" height="720" frameRate="30"><BaseURL>DASH_720.mp4</BaseURL></Representation>
<Representation id="2" bandwidth="1200000" width="854" height="480" frameRate="30000/1001"><BaseURL>DASH_480.mp4</BaseURL></Representation></AdaptationSet>
<AdaptationSet contentType="audio"><Representation id="5" bandwidth="128000" audioSamplingRate="44100"><BaseURL>DASH_AUDIO_128.mp4</BaseURL></Representation>
<Representation id="6" bandwidth="64000"><BaseURL>DASH_AUDIO_64.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`;

test("DASH manifest: video renditions and audio tracks, URLs resolved against the manifest", () => {
  const { video, audio } = parseDashManifest(MPD, "https://v.redd.it/abc123/DASHPlaylist.mpd?a=1");
  assert.deepEqual(video.map((v) => [v.height, v.fps, v.url]), [[720, 30, "https://v.redd.it/abc123/DASH_720.mp4"], [480, 29.97, "https://v.redd.it/abc123/DASH_480.mp4"]]);
  assert.deepEqual(audio.map((a) => a.url), ["https://v.redd.it/abc123/DASH_AUDIO_128.mp4", "https://v.redd.it/abc123/DASH_AUDIO_64.mp4"]);
  assert.deepEqual(parseDashManifest(`<AdaptationSet><Representation height="1"><BaseURL>http://insecure/x.mp4</BaseURL></Representation></AdaptationSet>`, "https://v.redd.it/x/").video, [], "non-https renditions dropped");
});

test("Reddit: API post → DASH formats with the best audio attached for merging", async () => {
  const ctx: SourceContext = {
    redditAccessToken: async () => "RT",
    fetchJson: async () => ({ data: { children: [{ data: { title: "Cat", subreddit_name_prefixed: "r/aww", is_video: true, preview: { images: [{ source: { url: "https://preview.redd.it/x.jpg" } }] },
      secure_media: { reddit_video: { fallback_url: "https://v.redd.it/abc123/DASH_720.mp4?source=fallback", dash_url: "https://v.redd.it/abc123/DASHPlaylist.mpd", has_audio: true, height: 720, width: 1280, duration: 10 } } } }] } }),
    fetchText: async (u) => { assert.equal(u, "https://v.redd.it/abc123/DASHPlaylist.mpd"); return MPD; },
  };
  const r = await inspectSource("https://www.reddit.com/r/aww/comments/abc123/cat/?utm_source=share", ctx);
  assert.equal(r.access.access, "platform_api");
  assert.deepEqual(r.formats.map((f) => [f.height, f.hasAudio, f.audioUrl]), [[720, true, "https://v.redd.it/abc123/DASH_AUDIO_128.mp4"], [480, true, "https://v.redd.it/abc123/DASH_AUDIO_128.mp4"]]);
  assert.equal(r.formats[0]!.estimatedSizeBytes, Math.round(((2400000 + 128000) * 10) / 8));
  assert.deepEqual([r.metadata.title, r.metadata.author], ["Cat", "r/aww"]);
});

test("Reddit: removed post → unavailable; link post → original file; manifest unreadable → fallback video only", async () => {
  const base = { redditAccessToken: async () => "RT" };
  const removed = await inspectSource("https://redd.it/abc123", { ...base, fetchJson: async () => ({ data: { children: [{ data: { removed_by_category: "moderator" } }] } }) });
  assert.equal(removed.access.access, "unavailable");
  const link = await inspectSource("https://redd.it/abc123", { ...base, fetchJson: async () => ({ data: { children: [{ data: { title: "x", url: "https://youtube.com/watch?v=1" } }] } }) });
  assert.equal(link.access.access, "original_file");
  const noMpd = await inspectSource("https://redd.it/abc123", { ...base,
    fetchJson: async () => ({ data: { children: [{ data: { secure_media: { reddit_video: { fallback_url: "https://v.redd.it/abc123/DASH_720.mp4", dash_url: "https://v.redd.it/abc123/DASHPlaylist.mpd", has_audio: true, height: 720 } } } }] } }),
    fetchText: async () => { throw new Error("403"); } });
  assert.deepEqual(noMpd.formats.map((f) => [f.id, f.hasAudio]), [["fallback", false]], "never claims audio it can't fetch");
});

test("Pinterest: detected, honest 'no file'; short link resolved only within the platform", async () => {
  const p = await inspectSource("https://www.pinterest.com/pin/123456/", { fetchJson: async () => ({}) });
  assert.deepEqual([p.source, p.access.access], ["pinterest", "original_file"]);
  const fb = await inspectSource("https://fb.watch/abc/", { fetchJson: async () => { throw new Error("no"); }, resolveRedirect: async () => "https://www.facebook.com/brand/videos/1234567890123/" });
  assert.equal(fb.resolvedFrom, "https://fb.watch/abc");
  assert.equal(fb.normalizedUrl, "https://www.facebook.com/brand/videos/1234567890123");
  assert.equal(fb.metadata.sourceMediaId, "1234567890123");
  const evil = await inspectSource("https://vm.tiktok.com/ZMx/", { fetchJson: async () => ({}), resolveRedirect: async () => "http://127.0.0.1/admin" });
  assert.equal(evil.resolvedFrom, null, "a redirect off the platform is ignored");
});

test("quality labels and default format choice (≤1080p MP4 with video)", () => {
  assert.equal(qualityLabel(1080), "1080p (Full HD)");
  assert.equal(qualityLabel(720), "720p (HD)");
  assert.equal(qualityLabel(360), "360p (SD)");
  const mk = (id: string, h: number, mime = "video/mp4") => ({ id, label: "", ext: "mp4", mimeType: mime, width: null, height: h, fps: null, bitrate: h, sizeBytes: null, estimatedSizeBytes: null, hasVideo: true, hasAudio: true });
  assert.equal(bestFormat([mk("a", 2160), mk("b", 1080), mk("c", 720)])!.id, "b");
});

test("media extractor: YouTube/Facebook video links get the two presets; non-video links don't", async () => {
  const { inspectSource, EXTRACTOR_PRESETS, facebookVideoLink } = await import("../src/media-sources");
  const ctx = { fetchJson: async () => { throw new Error("offline"); }, mediaExtractor: true };
  const yt = await inspectSource("https://youtu.be/dQw4w9WgXcQ", ctx);
  assert.equal(yt.access.access, "extractor");
  assert.deepEqual(yt.formats.map((f) => f.id), ["mp4-1080", "best"]);
  const fb = await inspectSource("https://www.facebook.com/reel/1234567890", ctx);
  assert.equal(fb.access.access, "extractor");
  assert.equal(facebookVideoLink("https://www.facebook.com/brand"), false);
  const page = await inspectSource("https://www.facebook.com/brand", ctx);
  assert.notEqual(page.access.access, "extractor");
  const channel = await inspectSource("https://www.youtube.com/@brand", ctx);
  assert.equal(channel.access.access, "original_file");
  const off = await inspectSource("https://youtu.be/dQw4w9WgXcQ", { fetchJson: ctx.fetchJson });
  assert.equal(off.access.access, "original_file", "without the extractor the old behaviour holds");
  assert.equal(EXTRACTOR_PRESETS[0]!.id, "mp4-1080");
});
