/** Source adapters: detection, declared capabilities, metadata (mocked provider responses), access decisions. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectSource, parseIsoDuration, sourceCapabilityTable, SourceHttpError, type SourceContext } from "../src/media-sources";

const ctx = (over: Partial<SourceContext> & { json?: (u: string) => unknown } = {}): SourceContext & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    fetchJson: async (u) => { calls.push(u); if (!over.json) throw new Error("offline"); return over.json(u); },
    ...over,
  };
};

test("ISO 8601 durations", () => {
  assert.equal(parseIsoDuration("PT15M51S"), 951);
  assert.equal(parseIsoDuration("PT1H2M3S"), 3723);
  assert.equal(parseIsoDuration("P1DT1S"), 86401);
  assert.equal(parseIsoDuration("P0D"), 0);
  assert.equal(parseIsoDuration("garbage"), null);
  assert.equal(parseIsoDuration(undefined), null);
});

test("every adapter declares its real capabilities; only file-bearing sources claim a file", () => {
  const t = Object.fromEntries(sourceCapabilityTable().map((r) => [r.source, r]));
  for (const s of ["tiktok", "threads", "capcut"]) {
    assert.deepEqual(t[s]!.originalFile, ["none"], s);
    assert.ok(t[s]!.noFileReason, s);
  }
  assert.deepEqual(t.youtube!.originalFile, ["extractor"]);
  assert.deepEqual(t.facebook!.originalFile, ["extractor", "connected_account", "page_public_content_access"]);
  assert.deepEqual(t.instagram!.originalFile, ["connected_account"]);
  for (const s of ["google_drive", "dropbox", "direct"]) assert.deepEqual(t[s]!.originalFile, ["direct"], s);
});

test("YouTube with an API key: Data API metadata (title, channel, duration, hd) — still no file", async () => {
  const c = ctx({
    youtubeApiKey: "KEY",
    json: () => ({ items: [{ snippet: { title: "Launch", channelTitle: "Brand", thumbnails: { high: { url: "https://i.ytimg.com/h.jpg" } } }, contentDetails: { duration: "PT1M5S", definition: "hd" }, status: { privacyStatus: "public" } }] }),
  });
  const r = await inspectSource("https://youtube.com/shorts/dQw4w9WgXcQ?si=x", c);
  assert.equal(r.source, "youtube");
  assert.match(c.calls[0]!, /^https:\/\/www\.googleapis\.com\/youtube\/v3\/videos\?part=snippet,contentDetails,status&id=dQw4w9WgXcQ&key=KEY$/);
  assert.deepEqual([r.metadata.title, r.metadata.author, r.metadata.durationSec, r.metadata.definition, r.metadata.via], ["Launch", "Brand", 65, "hd", "data_api"]);
  assert.equal(r.access.access, "original_file", "metadata is not a file");
});

test("YouTube: Data API returns no item → unavailable (private, removed or wrong id)", async () => {
  const r = await inspectSource("https://youtu.be/dQw4w9WgXcQ", ctx({ youtubeApiKey: "K", json: () => ({ items: [] }) }));
  assert.equal(r.metadata.available, false);
  assert.equal(r.access.access, "unavailable");
});

test("YouTube without a key: oEmbed; a 404 means unavailable, other errors mean unknown", async () => {
  const ok = await inspectSource("https://youtu.be/dQw4w9WgXcQ", ctx({ json: () => ({ title: "T", author_name: "C", thumbnail_url: "https://i.ytimg.com/x.jpg" }) }));
  assert.deepEqual([ok.metadata.title, ok.metadata.author, ok.metadata.via, ok.metadata.durationSec], ["T", "C", "oembed", null]);
  const gone = await inspectSource("https://youtu.be/dQw4w9WgXcQ", { fetchJson: async () => { throw new SourceHttpError("nf", 404); } });
  assert.equal(gone.access.access, "unavailable");
  const flaky = await inspectSource("https://youtu.be/dQw4w9WgXcQ", { fetchJson: async () => { throw new SourceHttpError("x", 503); } });
  assert.equal(flaky.access.access, "original_file");
});

test("Facebook: public Page access only when the operator declares Meta's PPCA approval; never fetched without a token", async () => {
  const c = ctx();
  const plain = await inspectSource("https://www.facebook.com/brand/videos/1234567890123/", c);
  assert.equal(plain.access.access, "connected_account");
  assert.equal(c.calls.length, 0, "Meta oEmbed needs an app token; nothing is requested without one");
  const ppca = await inspectSource("https://www.facebook.com/brand/videos/1234567890123/", ctx({ metaPageContentAccess: true }));
  assert.equal(ppca.access.access, "page_public_content_access");
  const short = await inspectSource("https://fb.watch/abc/", ctx());
  assert.equal(short.access.access, "original_file");
});

test("direct and cloud links: download; Threads/CapCut: original file; metadata never fetched from the user's host", async () => {
  const c = ctx({ json: () => { throw new Error("must not be called"); } });
  const d = await inspectSource("https://cdn.example.com/a/clip.webm", c);
  assert.deepEqual([d.source, d.access.access, d.metadata.title], ["direct", "download", "clip.webm"]);
  assert.equal((await inspectSource("https://www.dropbox.com/s/x/v.mov?dl=0", c)).source, "dropbox");
  assert.equal((await inspectSource("https://www.threads.net/@a/post/x", c)).access.access, "original_file");
  assert.equal(c.calls.length, 0);
  await assert.rejects(inspectSource("not a url", c));
});
