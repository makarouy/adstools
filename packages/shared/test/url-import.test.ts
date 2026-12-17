import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyUrl,
  parseHttpUrl,
  isPrivateIpv4,
  isPrivateIpv6,
  isForbiddenHostname,
  detectPlatform,
  oembedEndpoint,
} from "../src/url-import";

test("parseHttpUrl rejects non-http, creds, and junk", () => {
  assert.equal(parseHttpUrl("ftp://x/y"), null);
  assert.equal(parseHttpUrl("file:///etc/passwd"), null);
  assert.equal(parseHttpUrl("http://user:pass@host/x"), null);
  assert.equal(parseHttpUrl("not a url"), null);
  assert.ok(parseHttpUrl("https://example.com/v.mp4"));
});

test("private IPv4 ranges are detected", () => {
  for (const ip of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "172.16.5.4", "192.168.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1"]) {
    assert.equal(isPrivateIpv4(ip), true, ip);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34"]) {
    assert.equal(isPrivateIpv4(ip), false, ip);
  }
});

test("private IPv6 + mapped addresses are detected", () => {
  assert.equal(isPrivateIpv6("::1"), true);
  assert.equal(isPrivateIpv6("fe80::1"), true);
  assert.equal(isPrivateIpv6("fd00::abcd"), true);
  assert.equal(isPrivateIpv6("::ffff:169.254.169.254"), true);
  assert.equal(isPrivateIpv6("2606:4700:4700::1111"), false);
});

test("forbidden hostnames", () => {
  assert.equal(isForbiddenHostname("localhost"), true);
  assert.equal(isForbiddenHostname("foo.localhost"), true);
  assert.equal(isForbiddenHostname("metadata.google.internal"), true);
  assert.equal(isForbiddenHostname("169.254.169.254"), true);
  assert.equal(isForbiddenHostname("example.com"), false);
});

test("platform detection", () => {
  assert.equal(detectPlatform("www.youtube.com"), "youtube");
  assert.equal(detectPlatform("youtu.be"), "youtube");
  assert.equal(detectPlatform("vm.tiktok.com"), "tiktok");
  assert.equal(detectPlatform("instagram.com"), "instagram");
  assert.equal(detectPlatform("fb.watch"), "facebook");
  assert.equal(detectPlatform("example.com"), null);
});

test("classify: direct file", () => {
  const c = classifyUrl("https://cdn.example.com/a/clip.mp4?token=1");
  assert.equal(c.kind, "direct");
  assert.equal(c.downloadable, true);
});

test("classify: social is not downloadable but has a reason", () => {
  const c = classifyUrl("https://www.youtube.com/watch?v=abc");
  assert.equal(c.kind, "social");
  assert.equal(c.platform, "youtube");
  assert.equal(c.downloadable, false);
  assert.ok(c.reason && c.reason.length > 0);
});

test("classify: dropbox normalized to direct download", () => {
  const c = classifyUrl("https://www.dropbox.com/s/abc/clip.mp4?dl=0");
  assert.equal(c.kind, "cloud");
  assert.equal(c.cloud, "dropbox");
  assert.ok(c.fetchUrl.includes("dl=1"));
});

test("classify: google drive file id extracted", () => {
  const c = classifyUrl("https://drive.google.com/file/d/FILEID123/view?usp=sharing");
  assert.equal(c.cloud, "google_drive");
  assert.ok(c.fetchUrl.includes("export=download"));
  assert.ok(c.fetchUrl.includes("FILEID123"));
});

test("classify: generic https with no extension", () => {
  assert.equal(classifyUrl("https://example.com/video").kind, "generic");
});

test("oembed endpoints", () => {
  assert.equal(oembedEndpoint("youtube", "https://youtu.be/x")!.needsToken, false);
  assert.equal(oembedEndpoint("tiktok", "https://tiktok.com/x")!.needsToken, false);
  assert.equal(oembedEndpoint("facebook", "https://fb.watch/x")!.needsToken, true);
});

/* ---- authorized-source helpers (native video import) ---- */
import { facebookVideoId, instagramShortcode, sniffMediaType, SOCIAL_REASON } from "../src/url-import";
import { validateCarousel } from "../src/carousel";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("Threads and CapCut links are classified as social (never downloaded directly)", () => {
  for (const [url, platform] of [
    ["https://www.threads.net/@u/post/C9xyz", "threads"],
    ["https://www.threads.com/@u/post/C9xyz", "threads"],
    ["https://www.capcut.com/template-detail/123", "capcut"],
  ] as const) {
    const c = classifyUrl(url);
    assert.equal(c.kind, "social");
    assert.equal(c.platform, platform);
    assert.equal(c.downloadable, false);
    assert.equal(c.reason, SOCIAL_REASON[platform]);
  }
});

test("facebookVideoId reads the common Facebook video URL shapes", () => {
  assert.equal(facebookVideoId("https://www.facebook.com/MyPage/videos/1234567890123/"), "1234567890123");
  assert.equal(facebookVideoId("https://www.facebook.com/MyPage/videos/launch-day/1234567890123/"), "1234567890123");
  assert.equal(facebookVideoId("https://www.facebook.com/watch/?v=1234567890123"), "1234567890123");
  assert.equal(facebookVideoId("https://www.facebook.com/reel/1234567890123"), "1234567890123");
  assert.equal(facebookVideoId("https://m.facebook.com/video.php?v=1234567890123"), "1234567890123");
  assert.equal(facebookVideoId("https://fb.watch/abcDEF/"), null);
  assert.equal(facebookVideoId("https://www.facebook.com/MyPage"), null);
});

test("instagramShortcode reads post, reel and tv links", () => {
  assert.equal(instagramShortcode("https://www.instagram.com/reel/C1a2B3c4D5e/?igsh=x"), "C1a2B3c4D5e");
  assert.equal(instagramShortcode("https://www.instagram.com/p/C1a2B3c4D5e/"), "C1a2B3c4D5e");
  assert.equal(instagramShortcode("https://www.instagram.com/brand/reel/C1a2B3c4D5e/"), "C1a2B3c4D5e");
  assert.equal(instagramShortcode("https://www.instagram.com/brand/"), null);
});

test("sniffMediaType identifies real files by signature, not by name or header", () => {
  const fx = (f: string) => readFileSync(join(__dirname, "../../../e2e/fixtures", f)).subarray(0, 64);
  assert.equal(sniffMediaType(fx("sample.mp4")), "video/mp4");
  assert.equal(sniffMediaType(fx("sample.mov")), "video/quicktime");
  assert.equal(sniffMediaType(fx("sample.webm")), "video/webm");
  assert.equal(sniffMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "image/jpeg");
  assert.equal(sniffMediaType(Buffer.from("\x89PNG\r\n\x1a\n", "latin1")), "image/png");
  assert.equal(sniffMediaType(Buffer.from("<!doctype html><html>")), null);
});

test("Facebook video carousel is reported as unsupported (no organic video carousel)", () => {
  const v = validateCarousel("facebook", [{ type: "video" }, { type: "video" }]);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(" "), /no organic video carousel/);
});

import { normalizeImportUrl, youtubeVideoId, tiktokVideoId, extractUrls, parseOembed, hostIs } from "../src/url-import";

test("look-alike hosts are not platforms (endsWith bug)", () => {
  assert.equal(detectPlatform("eviltiktok.com"), null);
  assert.equal(detectPlatform("notfacebook.com"), null);
  assert.equal(detectPlatform("m.facebook.com"), "facebook");
  assert.equal(hostIs("a.b.dropbox.com", "dropbox.com"), true);
  assert.equal(hostIs("xdropbox.com", "dropbox.com"), false);
});

test("YouTube ids from every link shape, normalized to one URL", () => {
  for (const u of ["https://youtu.be/dQw4w9WgXcQ?si=abc", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share",
    "https://m.youtube.com/watch?v=dQw4w9WgXcQ", "https://www.youtube.com/shorts/dQw4w9WgXcQ", "https://www.youtube.com/embed/dQw4w9WgXcQ"]) {
    assert.equal(youtubeVideoId(u), "dQw4w9WgXcQ", u);
    assert.equal(normalizeImportUrl(u), "https://www.youtube.com/watch?v=dQw4w9WgXcQ", u);
  }
  assert.equal(youtubeVideoId("https://www.youtube.com/@channel"), null);
});

test("social links lose tracking params; direct/cloud links keep their query (could be a signature)", () => {
  assert.equal(normalizeImportUrl("https://m.facebook.com/page/videos/123456789/?mibextid=x&fbclid=y#c"), "https://www.facebook.com/page/videos/123456789");
  assert.equal(normalizeImportUrl("https://instagram.com/reel/AbCdEf12345/?igsh=zz&utm_source=ig"), "https://www.instagram.com/reel/AbCdEf12345");
  const signed = "https://bucket.s3.amazonaws.com/v.mp4?X-Amz-Signature=abc&utm_source=x";
  assert.equal(normalizeImportUrl(signed + "#t=5"), signed);
  assert.equal(normalizeImportUrl("ftp://x"), null);
});

test("TikTok video id", () => {
  assert.equal(tiktokVideoId("https://www.tiktok.com/@scout2015/video/6718335390845095173?is_from_webapp=1"), "6718335390845095173");
  assert.equal(tiktokVideoId("https://vm.tiktok.com/ZMabc/"), null);
});

test("classify: images, cloud labels, access model", () => {
  assert.deepEqual([classifyUrl("https://media.example.com/a.JPG").kind, classifyUrl("https://media.example.com/a.JPG").mediaType], ["direct", "image"]);
  assert.equal(classifyUrl("https://media.example.com/a.webm").mediaType, "video");
  assert.equal(classifyUrl("https://media.example.com/a.mov").label, "Direct video file");
  assert.equal(classifyUrl("https://www.dropbox.com/s/abc/v.mp4?dl=0").label, "Dropbox file");
  assert.match(classifyUrl("https://drive.google.com/file/d/FILEID123/view").fetchUrl, /^https:\/\/drive\.usercontent\.google\.com\/download\?id=FILEID123&export=download&confirm=t$/);
  assert.equal(classifyUrl("https://www.instagram.com/reel/AbCdEf12345/").access, "connected_account");
  assert.equal(classifyUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ").access, "original_file");
  assert.equal(classifyUrl("https://www.capcut.com/t/abc").access, "original_file");
  assert.equal(classifyUrl("https://example.com/page").access, "download");
  assert.equal(classifyUrl("nope").access, "none");
});

test("extractUrls: splits pasted text, dedupes by canonical form, reports non-links and the cap", () => {
  const r = extractUrls("https://youtu.be/dQw4w9WgXcQ, https://www.youtube.com/watch?v=dQw4w9WgXcQ\nhello https://media.example.com/a.mp4", 20);
  assert.deepEqual(r.urls, ["https://youtu.be/dQw4w9WgXcQ", "https://media.example.com/a.mp4"]);
  assert.deepEqual(r.rejected, ["hello"]);
  const many = extractUrls(Array.from({ length: 25 }, (_, i) => `https://media.example.com/${i}.mp4`).join("\n"), 20);
  assert.equal(many.urls.length, 20);
  assert.equal(many.truncated, true);
});

test("parseOembed keeps only real https values", () => {
  assert.deepEqual(parseOembed({ title: " T ", thumbnail_url: "http://insecure/x.jpg", author_name: "A" }), { title: "T", thumbnail: null, author: "A" });
  assert.deepEqual(parseOembed(null), { title: null, thumbnail: null, author: null });
});

test("Meta oEmbed takes the app token when configured", () => {
  assert.equal(oembedEndpoint("facebook", "https://www.facebook.com/x/videos/1")!.needsToken, true);
  const withToken = oembedEndpoint("instagram", "https://www.instagram.com/p/AbCdEf12345", "1|s")!;
  assert.equal(withToken.needsToken, false);
  assert.match(withToken.endpoint, /access_token=1%7Cs/);
});
