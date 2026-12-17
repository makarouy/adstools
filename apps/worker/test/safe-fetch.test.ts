/**
 * SSRF and redirect-attack handling in safeDownload. DNS and HTTP are faked via
 * the `io` seam; every hop still goes through parseHttpUrl + resolveAndValidate.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough, Readable, Writable } from "node:stream";
import { safeDownload, resolveAndValidate, UnsafeUrlError, DownloadError } from "../src/net/safe-fetch";

const PUBLIC: Record<string, string[]> = { "cdn.example.com": ["93.184.216.34"], "other.example.net": ["151.101.1.69"], "rebind.example.org": ["10.0.0.5"], "mixed.example.org": ["93.184.216.34", "127.0.0.1"] };
const lookup = async (h: string) => (PUBLIC[h] ?? []).map((address) => ({ address, family: 4 }));

function response(status: number, headers: Record<string, string>, body = ""): any {
  const r = Readable.from(body ? [Buffer.from(body)] : []) as any;
  r.statusCode = status;
  r.headers = headers;
  return r;
}
const sink = () => new PassThrough().resume() as unknown as Writable;

function server(routes: Record<string, () => any>) {
  const hits: string[] = [];
  return {
    hits,
    request: async (u: URL, ip: string) => {
      hits.push(`${u.host}${u.pathname} @${ip}`);
      const h = routes[`${u.host}${u.pathname}`];
      if (!h) throw new Error(`unexpected request to ${u}`);
      return h();
    },
  };
}

test("private, loopback, link-local and cloud-metadata targets are refused before any request", async () => {
  for (const url of ["http://127.0.0.1/x.mp4", "http://169.254.169.254/latest/meta-data/", "http://[::1]/x", "http://10.1.2.3/x", "http://localhost/x", "http://metadata.google.internal/x", "http://192.168.0.10/x"]) {
    const s = server({});
    await assert.rejects(safeDownload(url, sink(), { io: { lookup, request: s.request } }), UnsafeUrlError, url);
    assert.equal(s.hits.length, 0, url);
  }
});

test("DNS answers are checked: a public name resolving to a private IP (rebinding) is refused, even if only one record is private", async () => {
  await assert.rejects(resolveAndValidate("rebind.example.org", lookup), /private address/);
  await assert.rejects(resolveAndValidate("mixed.example.org", lookup), /private address/);
  assert.equal(await resolveAndValidate("cdn.example.com", lookup), "93.184.216.34", "the validated IP is the one pinned");
});

test("redirect to the cloud metadata endpoint is refused; the second hop is never requested", async () => {
  const s = server({ "cdn.example.com/v.mp4": () => response(302, { location: "http://169.254.169.254/latest/meta-data/iam" }) });
  await assert.rejects(safeDownload("https://cdn.example.com/v.mp4", sink(), { io: { lookup, request: s.request } }), UnsafeUrlError);
  assert.deepEqual(s.hits, ["cdn.example.com/v.mp4 @93.184.216.34"]);
});

test("redirect to a name that resolves privately is refused", async () => {
  const s = server({ "cdn.example.com/v.mp4": () => response(301, { location: "https://rebind.example.org/x.mp4" }) });
  await assert.rejects(safeDownload("https://cdn.example.com/v.mp4", sink(), { io: { lookup, request: s.request } }), /private address/);
  assert.equal(s.hits.length, 1);
});

test("redirect to a non-http scheme is refused", async () => {
  const s = server({ "cdn.example.com/v.mp4": () => response(302, { location: "file:///etc/passwd" }) });
  await assert.rejects(safeDownload("https://cdn.example.com/v.mp4", sink(), { io: { lookup, request: s.request } }), UnsafeUrlError);
});

test("a legitimate cross-host redirect is followed and each hop is pinned to its validated IP", async () => {
  const s = server({
    "cdn.example.com/v.mp4": () => response(302, { location: "https://other.example.net/real.mp4" }),
    "other.example.net/real.mp4": () => response(200, { "content-type": "video/mp4", "content-length": "4" }, "abcd"),
  });
  const r = await safeDownload("https://cdn.example.com/v.mp4", sink(), { io: { lookup, request: s.request } });
  assert.equal(r.finalUrl, "https://other.example.net/real.mp4");
  assert.equal(r.bytesWritten, 4);
  assert.deepEqual(s.hits, ["cdn.example.com/v.mp4 @93.184.216.34", "other.example.net/real.mp4 @151.101.1.69"]);
});

test("redirect loops stop after 5 hops", async () => {
  const s = server({ "cdn.example.com/loop": () => response(302, { location: "/loop" }) });
  await assert.rejects(safeDownload("https://cdn.example.com/loop", sink(), { io: { lookup, request: s.request } }), /Too many redirects/);
  assert.equal(s.hits.length, 6);
});

test("disallowed content type and oversize files are refused", async () => {
  const html = server({ "cdn.example.com/p": () => response(200, { "content-type": "text/html" }, "<html>") });
  await assert.rejects(safeDownload("https://cdn.example.com/p", sink(), { io: { lookup, request: html.request } }), (e: unknown) => e instanceof DownloadError && e.contentType === "text/html");
  const big = server({ "cdn.example.com/b.mp4": () => response(200, { "content-type": "video/mp4", "content-length": "999" }, "x") });
  await assert.rejects(safeDownload("https://cdn.example.com/b.mp4", sink(), { maxBytes: 10, io: { lookup, request: big.request } }), /too large/);
  const lying = server({ "cdn.example.com/l.mp4": () => response(200, { "content-type": "video/mp4" }, "x".repeat(50)) });
  await assert.rejects(safeDownload("https://cdn.example.com/l.mp4", sink(), { maxBytes: 10, io: { lookup, request: lying.request } }), /exceeds 10 bytes/, "size is enforced while streaming, not only from Content-Length");
});
