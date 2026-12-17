/**
 * Insights parsing tests for the official APIs (mocked fetch — not live).
 * Each adapter normalizes the provider's response to numeric metrics and reads
 * missing fields as 0 (never fabricates).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getPostInsights } from "../src/providers/facebook";
import { getMediaInsights } from "../src/providers/instagram";
import { getVideoStats } from "../src/providers/youtube";
import { getVideoStats as tiktokVideoStats } from "../src/providers/tiktok";

function mock(handler: (url: string) => unknown) {
  (globalThis as any).fetch = async (input: URL | string) => {
    const json = handler(String(input));
    return { ok: true, status: 200, json: async () => json } as unknown as Response;
  };
}

test("facebook.getPostInsights normalizes edges + post_impressions", async () => {
  mock(() => ({
    shares: { count: 4 },
    likes: { summary: { total_count: 10 } },
    comments: { summary: { total_count: 3 } },
    insights: { data: [{ name: "post_impressions", values: [{ value: 1234 }] }] },
  }));
  const r = await getPostInsights("PID", "tok");
  assert.deepEqual(r, { impressions: 1234, likes: 10, comments: 3, shares: 4 });
});

test("facebook.getPostInsights reads missing fields as 0", async () => {
  mock(() => ({ likes: { summary: { total_count: 2 } } }));
  const r = await getPostInsights("PID", "tok");
  assert.deepEqual(r, { impressions: 0, likes: 2, comments: 0, shares: 0 });
});

test("instagram.getMediaInsights combines fields + insights edge", async () => {
  mock((url) => {
    if (url.includes("/insights")) return { data: [{ name: "reach", values: [{ value: 500 }] }, { name: "saved", values: [{ value: 12 }] }] };
    return { like_count: 42, comments_count: 5 };
  });
  const r = await getMediaInsights("MID", "tok");
  assert.deepEqual(r, { reach: 500, saved: 12, likes: 42, comments: 5 });
});

test("instagram.getMediaInsights tolerates an insights edge that errors", async () => {
  mock((url) => {
    if (url.includes("/insights")) return { error: { message: "no insights", code: 100 } };
    return { like_count: 7, comments_count: 1 };
  });
  const r = await getMediaInsights("MID", "tok");
  assert.deepEqual(r, { reach: 0, saved: 0, likes: 7, comments: 1 });
});

test("youtube.getVideoStats parses string counts to numbers", async () => {
  mock(() => ({ items: [{ statistics: { viewCount: "9001", likeCount: "120", commentCount: "8" } }] }));
  const r = await getVideoStats("VID", "tok");
  assert.deepEqual(r, { views: 9001, likes: 120, comments: 8 });
});

test("youtube.getVideoStats reads a hidden like count as 0", async () => {
  mock(() => ({ items: [{ statistics: { viewCount: "50" } }] }));
  const r = await getVideoStats("VID", "tok");
  assert.deepEqual(r, { views: 50, likes: 0, comments: 0 });
});

test("tiktok.getVideoStats normalizes the video/query response", async () => {
  mock(() => ({ data: { videos: [{ view_count: 1000, like_count: 50, comment_count: 7, share_count: 3 }] }, error: { code: "ok" } }));
  const r = await tiktokVideoStats("tok", "VID");
  assert.deepEqual(r, { views: 1000, likes: 50, comments: 7, shares: 3 });
});
