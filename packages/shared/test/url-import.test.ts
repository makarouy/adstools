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
