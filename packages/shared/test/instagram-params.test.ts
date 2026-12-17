/**
 * Exact request-parameter tests for every Instagram media type, verified
 * against Meta's Content Publishing docs. Two layers:
 *  (a) singleMediaParams() — the pure parameter builder.
 *  (b) buildInstagramContainer() — the params actually POSTed to /{ig}/media,
 *      captured via a mocked Graph API (NOT a live integration).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  singleMediaParams,
  buildInstagramContainer,
  type IgMediaItem,
} from "../src/providers/instagram";

const img = (u = "https://cdn/x.jpg"): IgMediaItem => ({ url: u, type: "image" });
const vid = (u = "https://cdn/x.mp4"): IgMediaItem => ({ url: u, type: "video" });

/* ---- (a) pure builder ---- */
test("feed image → image_url + caption, NO media_type", () => {
  const p = singleMediaParams("photos", img(), "hi");
  assert.deepEqual(p, { image_url: "https://cdn/x.jpg", caption: "hi" });
  assert.equal("media_type" in p, false);
});
test("image STORY → image_url + media_type=STORIES, NO caption", () => {
  const p = singleMediaParams("story", img(), "hi");
  assert.deepEqual(p, { image_url: "https://cdn/x.jpg", media_type: "STORIES" });
  assert.equal("caption" in p, false);
});
test("video STORY → video_url + media_type=STORIES, NO caption", () => {
  const p = singleMediaParams("story", vid(), "hi");
  assert.deepEqual(p, { video_url: "https://cdn/x.mp4", media_type: "STORIES" });
  assert.equal("caption" in p, false);
});
test("reel → video_url + media_type=REELS + caption", () => {
  const p = singleMediaParams("reel", vid(), "hi");
  assert.deepEqual(p, { video_url: "https://cdn/x.mp4", media_type: "REELS", caption: "hi" });
});
test("video (feed) → published as REELS", () => {
  const p = singleMediaParams("video", vid(), "hi");
  assert.equal(p.media_type, "REELS");
  assert.equal(p.video_url, "https://cdn/x.mp4");
});

/* ---- (b) params as actually sent to /{ig}/media ---- */
type Captured = { path: string; body: Record<string, string> };
function mockGraph(onPost?: (c: Captured) => void) {
  (globalThis as { fetch: unknown }).fetch = async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST") {
      const body = Object.fromEntries(new URLSearchParams(String(init?.body))) as Record<string, string>;
      onPost?.({ path: u.pathname, body });
      return { ok: true, status: 200, json: async () => ({ id: "cID" }) } as unknown as Response;
    }
    // GET (container status polls)
    return { ok: true, status: 200, json: async () => ({ status_code: "FINISHED" }) } as unknown as Response;
  };
}

test("buildInstagramContainer posts STORIES params for an image story", async () => {
  const captured: Captured[] = [];
  mockGraph((c) => captured.push(c));
  await buildInstagramContainer({ kind: "story", igUserId: "I", pageToken: "T", items: [img()], caption: "ignored", pollIntervalMs: 0, pollMaxAttempts: 1 });
  const media = captured.find((c) => c.path.endsWith("/media"))!;
  assert.equal(media.body.media_type, "STORIES");
  assert.equal(media.body.image_url, "https://cdn/x.jpg");
  assert.equal("caption" in media.body, false);
});

test("buildInstagramContainer posts REELS for a reel, STORIES for a video story", async () => {
  let cap: Captured[] = [];
  mockGraph((c) => cap.push(c));
  await buildInstagramContainer({ kind: "reel", igUserId: "I", pageToken: "T", items: [vid()], caption: "c", pollIntervalMs: 0, pollMaxAttempts: 1 });
  assert.equal(cap.find((c) => c.path.endsWith("/media"))!.body.media_type, "REELS");

  cap = [];
  await buildInstagramContainer({ kind: "story", igUserId: "I", pageToken: "T", items: [vid()], pollIntervalMs: 0, pollMaxAttempts: 1 });
  const m = cap.find((c) => c.path.endsWith("/media"))!;
  assert.equal(m.body.media_type, "STORIES");
  assert.equal(m.body.video_url, "https://cdn/x.mp4");
});

test("buildInstagramContainer carousel: children use is_carousel_item, parent CAROUSEL", async () => {
  const cap: Captured[] = [];
  mockGraph((c) => cap.push(c));
  await buildInstagramContainer({ kind: "carousel", igUserId: "I", pageToken: "T", items: [img("https://cdn/a.jpg"), vid("https://cdn/b.mp4")], caption: "cap", pollIntervalMs: 0, pollMaxAttempts: 1 });
  const posts = cap.filter((c) => c.path.endsWith("/media"));
  // two children + one parent
  assert.equal(posts.length, 3);
  assert.equal(posts[0]!.body.is_carousel_item, "true");
  assert.equal(posts[0]!.body.image_url, "https://cdn/a.jpg");
  assert.equal(posts[1]!.body.is_carousel_item, "true");
  assert.equal(posts[1]!.body.media_type, "VIDEO");
  assert.equal(posts[2]!.body.media_type, "CAROUSEL");
  assert.equal(posts[2]!.body.caption, "cap");
});
