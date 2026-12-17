import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertInstagramPublishable,
  classifyPublishOutcome,
  buildInstagramContainer,
  publishInstagramContainer,
  getContainerStatus,
  AmbiguousPublishError,
  type IgMediaItem,
} from "../src/providers/instagram";
import { FacebookError } from "../src/providers/facebook";

/** Mocked Graph API — NOT a live Instagram integration. */
function mockFetch(handler: (url: string, method: string, body: URLSearchParams) => { status?: number; json: unknown } | (() => never)) {
  const calls: { url: string; method: string }[] = [];
  (globalThis as { fetch: unknown }).fetch = async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url: u.pathname, method });
    const r = handler(u.origin + u.pathname, method, new URLSearchParams(typeof init?.body === "string" ? init.body : undefined));
    if (typeof r === "function") return r();
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json } as unknown as Response;
  };
  return calls;
}

const https = (n: number, type: "image" | "video" = "image"): IgMediaItem[] =>
  Array.from({ length: n }, (_, i) => ({ url: `https://cdn/x${i}.${type === "image" ? "jpg" : "mp4"}`, type }));

/* ---- strict validation (before any API call) ---- */
test("validation: reel requires video", () => {
  assert.throws(() => assertInstagramPublishable("reel", https(1, "image")), /requires a video/i);
  assert.doesNotThrow(() => assertInstagramPublishable("reel", https(1, "video")));
});
test("validation: single image requires image", () => {
  assert.throws(() => assertInstagramPublishable("photos", https(1, "video")), /requires an image/i);
});
test("validation: story accepts image or video", () => {
  assert.doesNotThrow(() => assertInstagramPublishable("story", https(1, "image")));
  assert.doesNotThrow(() => assertInstagramPublishable("story", https(1, "video")));
});
test("validation: carousel 2-10 and rejects 11", () => {
  assert.doesNotThrow(() => assertInstagramPublishable("carousel", https(2)));
  assert.throws(() => assertInstagramPublishable("carousel", https(11)), /at most 10/i);
});
test("validation: non-https media rejected", () => {
  assert.throws(() => assertInstagramPublishable("photos", [{ url: "http://cdn/x.jpg", type: "image" }]), /HTTPS/i);
});
test("validation: empty media rejected", () => {
  assert.throws(() => assertInstagramPublishable("photos", []), /No media/i);
});

/* ---- error classification ---- */
test("classify: permanent vs retryable vs ambiguous", () => {
  const perm = new FacebookError("x", 190); (perm as { retryable: boolean }).retryable = false;
  assert.equal(classifyPublishOutcome(perm), "permanent");
  const retry = new FacebookError("x", 4); // retryable by code
  assert.equal(classifyPublishOutcome(retry), "retryable");
  assert.equal(classifyPublishOutcome(new AmbiguousPublishError("?", "c1")), "ambiguous");
  assert.equal(classifyPublishOutcome(new Error("network")), "retryable");
});

/* ---- 429 and 5xx are retryable ---- */
test("HTTP 429 is retryable", async () => {
  mockFetch(() => ({ status: 429, json: { error: { message: "rate" } } }));
  const err = await buildInstagramContainer({ kind: "photos", igUserId: "I", pageToken: "T", items: https(1), pollIntervalMs: 0, pollMaxAttempts: 1 }).catch((e) => e);
  assert.ok(err instanceof FacebookError);
  assert.equal(err.retryable, true);
});
test("HTTP 503 is retryable", async () => {
  mockFetch(() => ({ status: 503, json: {} }));
  const err = await buildInstagramContainer({ kind: "photos", igUserId: "I", pageToken: "T", items: https(1), pollIntervalMs: 0, pollMaxAttempts: 1 }).catch((e) => e);
  assert.equal(classifyPublishOutcome(err), "retryable");
});

/* ---- ambiguous publish: network failure after request ---- */
test("network failure during media_publish → AmbiguousPublishError with container id", async () => {
  mockFetch((url, method) => {
    if (method === "POST" && url.endsWith("/media_publish")) return () => { throw new TypeError("socket hang up"); };
    return { json: { id: "c1", status_code: "FINISHED" } };
  });
  const err = await publishInstagramContainer("I", "T", "c1").catch((e) => e);
  assert.ok(err instanceof AmbiguousPublishError);
  assert.equal(err.containerId, "c1");
});

/* ---- reconciliation: a published container is detectable ---- */
test("getContainerStatus reports PUBLISHED (used for reconciliation)", async () => {
  mockFetch(() => ({ json: { status_code: "PUBLISHED" } }));
  assert.equal(await getContainerStatus("c1", "T"), "PUBLISHED");
});

/* ---- a clean API rejection at publish is NOT ambiguous ---- */
test("FacebookError at media_publish is definite (not ambiguous)", async () => {
  mockFetch((url, method) => {
    if (method === "POST" && url.endsWith("/media_publish")) return { status: 400, json: { error: { message: "bad", code: 100 } } };
    return { json: { id: "c1", status_code: "FINISHED" } };
  });
  const err = await publishInstagramContainer("I", "T", "c1").catch((e) => e);
  assert.ok(err instanceof FacebookError);
  assert.equal(err instanceof AmbiguousPublishError, false);
});
