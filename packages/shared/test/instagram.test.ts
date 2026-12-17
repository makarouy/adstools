import { test } from "node:test";
import assert from "node:assert/strict";
import { publishInstagram, type IgMediaItem } from "../src/providers/instagram";
import { FacebookError } from "../src/providers/facebook";

/**
 * Instagram adapter tests against MOCKED Graph API responses. These verify the
 * container → publish sequence and error handling only; they do NOT prove
 * real-world publishing (no live Instagram account is contacted).
 */

type Handler = (url: string, method: string, body: URLSearchParams) => { status?: number; json: unknown };

function mockFetch(handler: Handler) {
  const calls: { url: string; method: string; params: Record<string, string> }[] = [];
  (globalThis as { fetch: unknown }).fetch = async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const body = new URLSearchParams(typeof init?.body === "string" ? init.body : (init?.body as URLSearchParams | undefined));
    // record GET query params or POST body params
    const params: Record<string, string> = {};
    (method === "GET" ? u.searchParams : body).forEach((v, k) => (params[k] = v));
    calls.push({ url: u.origin + u.pathname, method, params });
    const r = handler(u.origin + u.pathname, method, body);
    return {
      ok: (r.status ?? 200) < 400,
      status: r.status ?? 200,
      json: async () => r.json,
    } as unknown as Response;
  };
  return calls;
}

const img = (n: number): IgMediaItem[] => Array.from({ length: n }, (_, i) => ({ url: `https://cdn/x${i}.jpg`, type: "image" }));
const base = { igUserId: "IG1", pageToken: "T", pollIntervalMs: 0, pollMaxAttempts: 3 } as const;

test("image carousel: children → carousel container → publish", async () => {
  let nextId = 100;
  const calls = mockFetch((url, method) => {
    if (method === "POST" && url.endsWith("/media")) return { json: { id: `c${nextId++}` } };
    if (method === "POST" && url.endsWith("/media_publish")) return { json: { id: "MEDIA_OK" } };
    if (method === "GET") return { json: { status_code: "FINISHED", permalink: "https://instagram.com/p/x" } };
    return { json: {} };
  });
  const out = await publishInstagram({ ...base, kind: "carousel", caption: "hi", items: img(3) });
  assert.equal(out.providerPostId, "MEDIA_OK");
  const mediaPosts = calls.filter((c) => c.method === "POST" && c.url.endsWith("/media"));
  assert.equal(mediaPosts.length, 4, "3 children + 1 carousel parent");
  assert.equal(mediaPosts[3]!.params.media_type, "CAROUSEL");
  assert.equal(mediaPosts[3]!.params.children!.split(",").length, 3);
  assert.ok(mediaPosts.slice(0, 3).every((c) => c.params.is_carousel_item === "true"));
});

test("video carousel: video children use media_type=VIDEO and are polled", async () => {
  const calls = mockFetch((url, method) => {
    if (method === "POST" && url.endsWith("/media")) return { json: { id: "cv" } };
    if (method === "POST" && url.endsWith("/media_publish")) return { json: { id: "VID_OK" } };
    if (method === "GET") return { json: { status_code: "FINISHED" } };
    return { json: {} };
  });
  const items: IgMediaItem[] = [
    { url: "https://cdn/a.mp4", type: "video" },
    { url: "https://cdn/b.mp4", type: "video" },
  ];
  const out = await publishInstagram({ ...base, kind: "carousel", items });
  assert.equal(out.providerPostId, "VID_OK");
  const childPosts = calls.filter((c) => c.method === "POST" && c.url.endsWith("/media") && c.params.is_carousel_item === "true");
  assert.ok(childPosts.every((c) => c.params.media_type === "VIDEO"));
  assert.ok(calls.some((c) => c.method === "GET"), "video children are polled for status");
});

test("mixed image + video carousel succeeds", async () => {
  mockFetch((url, method) => {
    if (method === "POST" && url.endsWith("/media")) return { json: { id: "cm" } };
    if (method === "POST" && url.endsWith("/media_publish")) return { json: { id: "MIX_OK" } };
    return { json: { status_code: "FINISHED" } };
  });
  const items: IgMediaItem[] = [
    { url: "https://cdn/a.jpg", type: "image" },
    { url: "https://cdn/b.mp4", type: "video" },
  ];
  const out = await publishInstagram({ ...base, kind: "carousel", items });
  assert.equal(out.providerPostId, "MIX_OK");
});

test("too many slides is rejected before any API call", async () => {
  let posted = false;
  mockFetch((url, method) => {
    if (method === "POST") posted = true;
    return { json: { id: "x", status_code: "FINISHED" } };
  });
  await assert.rejects(() => publishInstagram({ ...base, kind: "carousel", items: img(11) }), /at most 10/i);
  assert.equal(posted, false);
});

test("invalid media (API 400) surfaces a FacebookError", async () => {
  mockFetch(() => ({ status: 400, json: { error: { message: "Invalid image_url", code: 100 } } }));
  await assert.rejects(() => publishInstagram({ ...base, kind: "photos", items: img(1) }), FacebookError);
});

test("missing permissions (code 10) is a FacebookError", async () => {
  mockFetch(() => ({ status: 403, json: { error: { message: "permission", code: 10 } } }));
  await assert.rejects(() => publishInstagram({ ...base, kind: "photos", items: img(1) }), /permission/i);
});

test("expired token (code 190) is non-retryable", async () => {
  mockFetch(() => ({ status: 401, json: { error: { message: "token expired", code: 190 } } }));
  const err = await publishInstagram({ ...base, kind: "photos", items: img(1) }).catch((e) => e);
  assert.ok(err instanceof FacebookError);
  assert.equal(err.retryable, false);
});

test("publish-limit subcode 2207024 is non-retryable", async () => {
  mockFetch((url, method) => {
    if (method === "POST" && url.endsWith("/media_publish")) {
      return { status: 400, json: { error: { message: "limit", code: 9, error_subcode: 2207024 } } };
    }
    return { json: { id: "c", status_code: "FINISHED" } };
  });
  const err = await publishInstagram({ ...base, kind: "photos", items: img(1) }).catch((e) => e);
  assert.ok(err instanceof FacebookError);
  assert.equal(err.retryable, false);
});

test("transient rate limit (code 4) is retryable", async () => {
  mockFetch(() => ({ status: 400, json: { error: { message: "rate", code: 4 } } }));
  const err = await publishInstagram({ ...base, kind: "photos", items: img(1) }).catch((e) => e);
  assert.ok(err instanceof FacebookError);
  assert.equal(err.retryable, true);
});

test("container stuck in ERROR throws instead of publishing", async () => {
  let published = false;
  mockFetch((url, method) => {
    if (method === "POST" && url.endsWith("/media_publish")) { published = true; return { json: { id: "NO" } }; }
    if (method === "POST") return { json: { id: "c" } };
    return { json: { status_code: "ERROR" } };
  });
  await assert.rejects(() => publishInstagram({ ...base, kind: "reel", items: [{ url: "https://cdn/a.mp4", type: "video" }] }), /could not process/i);
  assert.equal(published, false, "never publishes an errored container");
});

test("single image: one container then publish", async () => {
  const calls = mockFetch((url, method) => {
    if (method === "POST" && url.endsWith("/media")) return { json: { id: "ci" } };
    if (method === "POST" && url.endsWith("/media_publish")) return { json: { id: "IMG_OK" } };
    return { json: { permalink: "https://instagram.com/p/y" } };
  });
  const out = await publishInstagram({ ...base, kind: "photos", caption: "c", items: img(1) });
  assert.equal(out.providerPostId, "IMG_OK");
  assert.equal(calls.filter((c) => c.method === "POST" && c.url.endsWith("/media")).length, 1);
});
