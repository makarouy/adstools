/**
 * YouTube adapter tests. Google OAuth + Data API are MOCKED (fetch) — not a
 * live integration. Covers the OAuth URL, token exchange/refresh, channel
 * listing, the resumable upload request shape, native scheduling (publishAt),
 * and error classification.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getLoginUrl, exchangeCodeForToken, refreshAccessToken, getChannels,
  buildVideoResource, publishVideo, classifyYouTubeOutcome, YouTubeError,
  getChannelStatus, getVideoStatuses,
} from "../src/providers/youtube";
import { classifyPublishOutcome } from "../src/providers/instagram";

type Resp = { status?: number; json?: unknown; headers?: Record<string, string> } | (() => never);
function mock(handler: (url: string, method: string, body: string) => Resp) {
  const calls: { url: string; method: string; body: string }[] = [];
  (globalThis as any).fetch = async (input: URL | string, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init!.body as string : "";
    calls.push({ url, method, body });
    const r = handler(url, method, body);
    if (typeof r === "function") return r();
    const headers = new Map(Object.entries(r.headers ?? {}));
    return {
      ok: (r.status ?? 200) < 400, status: r.status ?? 200,
      headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? headers.get(k) ?? null },
      json: async () => r.json ?? {},
    } as unknown as Response;
  };
  return calls;
}

test("getLoginUrl requests offline access, consent, upload scope and state", () => {
  const u = new URL(getLoginUrl({ clientId: "cid", redirectUri: "https://api/cb", state: "st" }));
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.equal(u.searchParams.get("state"), "st");
  assert.match(u.searchParams.get("scope") ?? "", /youtube\.upload/);
});

test("exchangeCodeForToken parses tokens", async () => {
  mock(() => ({ json: { access_token: "AT", refresh_token: "RT", expires_in: 3600 } }));
  const t = await exchangeCodeForToken({ clientId: "c", clientSecret: "s", redirectUri: "r", code: "x" });
  assert.equal(t.accessToken, "AT");
  assert.equal(t.refreshToken, "RT");
  assert.equal(t.expiresIn, 3600);
});

test("refreshAccessToken parses a new access token", async () => {
  mock(() => ({ json: { access_token: "AT2", expires_in: 3600 } }));
  const t = await refreshAccessToken({ clientId: "c", clientSecret: "s", refreshToken: "RT" });
  assert.equal(t.accessToken, "AT2");
});

test("getChannels maps id + title", async () => {
  mock(() => ({ json: { items: [{ id: "CH1", snippet: { title: "My Channel" } }] } }));
  const ch = await getChannels("AT");
  assert.deepEqual(ch, [{ id: "CH1", title: "My Channel" }]);
});

test("buildVideoResource: immediate is public; scheduled is private + publishAt", () => {
  const now = buildVideoResource({ title: "T" });
  assert.equal(now.status.privacyStatus, "public");
  assert.equal("publishAt" in now.status, false);
  const sched = buildVideoResource({ title: "T", publishAt: "2030-01-01T00:00:00.000Z" });
  assert.equal(sched.status.privacyStatus, "private");
  assert.equal(sched.status.publishAt, "2030-01-01T00:00:00.000Z");
});

test("publishVideo: resumable flow returns id + permalink; metadata carries title", async () => {
  const calls = mock((url, method) => {
    if (method === "POST" && url.includes("/upload/youtube")) {
      return { status: 200, headers: { location: "https://upload.session/abc" } };
    }
    if (method === "PUT") return { status: 200, json: { id: "VIDEO1" } };
    return { json: {} };
  });
  const out = await publishVideo({
    accessToken: "AT", title: "Hello", description: "desc",
    media: { body: "BYTES", contentType: "video/mp4", contentLength: 5 },
  });
  assert.equal(out.providerPostId, "VIDEO1");
  assert.equal(out.permalink, "https://www.youtube.com/watch?v=VIDEO1");
  const start = calls.find((c) => c.url.includes("/upload/youtube"))!;
  const resource = JSON.parse(start.body);
  assert.equal(resource.snippet.title, "Hello");
  assert.equal(resource.status.privacyStatus, "public");
});

test("publishVideo scheduled: metadata is private + publishAt", async () => {
  const calls = mock((url, method) => {
    if (method === "POST" && url.includes("/upload/youtube")) return { status: 200, headers: { location: "https://s/abc" } };
    if (method === "PUT") return { status: 200, json: { id: "V2" } };
    return { json: {} };
  });
  await publishVideo({
    accessToken: "AT", title: "T", publishAt: "2030-06-01T10:00:00.000Z",
    media: { body: "B", contentType: "video/mp4" },
  });
  const resource = JSON.parse(calls.find((c) => c.url.includes("/upload/youtube"))!.body);
  assert.equal(resource.status.privacyStatus, "private");
  assert.equal(resource.status.publishAt, "2030-06-01T10:00:00.000Z");
});

test("publishVideo: START 5xx is retryable", async () => {
  mock((url, method) => {
    if (method === "POST" && url.includes("/upload/youtube")) return { status: 503, json: { error: { message: "backend" } } };
    return { json: {} };
  });
  const err = await publishVideo({ accessToken: "AT", title: "T", media: { body: "B", contentType: "video/mp4" } }).catch((e) => e);
  assert.ok(err instanceof YouTubeError);
  assert.equal(err.retryable, true);
});

test("publishVideo: a failure during the byte upload is NOT retryable (no duplicate)", async () => {
  mock((url, method) => {
    if (method === "POST" && url.includes("/upload/youtube")) return { status: 200, headers: { location: "https://s/abc" } };
    if (method === "PUT") return { status: 500, json: { error: { message: "server" } } };
    return { json: {} };
  });
  const err = await publishVideo({ accessToken: "AT", title: "T", media: { body: "B", contentType: "video/mp4" } }).catch((e) => e);
  assert.ok(err instanceof YouTubeError);
  assert.equal(err.retryable, false); // never blind-retry an upload
});

test("publishVideo: network drop during upload → non-retryable, asks for manual check", async () => {
  mock((url, method) => {
    if (method === "POST" && url.includes("/upload/youtube")) return { status: 200, headers: { location: "https://s/abc" } };
    if (method === "PUT") return () => { throw new TypeError("socket hang up"); };
    return { json: {} };
  });
  const err = await publishVideo({ accessToken: "AT", title: "T", media: { body: "B", contentType: "video/mp4" } }).catch((e) => e);
  assert.ok(err instanceof YouTubeError);
  assert.equal(err.retryable, false);
  assert.match(err.message, /duplicate/i);
});

test("classification: YouTubeError flows through both helpers", () => {
  const retry = new YouTubeError("x", 503);
  const perm = new YouTubeError("x", 400, "invalidTitle");
  assert.equal(classifyYouTubeOutcome(retry), "retryable");
  assert.equal(classifyYouTubeOutcome(perm), "permanent");
  // the worker's shared classifier recognizes the retryable flag too
  assert.equal(classifyPublishOutcome(retry), "retryable");
  assert.equal(classifyPublishOutcome(perm), "permanent");
});

test("getChannelStatus reads part=status for the connected channel only", async () => {
  const calls = mock(() => ({ json: { items: [
    { id: "UCother", snippet: { title: "Other" }, status: { privacyStatus: "public" } },
    { id: "UC1", snippet: { title: "Brand" }, status: { privacyStatus: "public", isLinked: true, longUploadsStatus: "eligible", madeForKids: false } },
  ] } }));
  const c = await getChannelStatus("AT", "UC1");
  assert.equal(c?.longUploadsStatus, "eligible");
  assert.equal(c?.isLinked, true);
  assert.match(calls[0].url, /part=snippet%2Cstatus/);
  assert.equal(await getChannelStatus("AT", "UCmissing"), null);
});

test("getVideoStatuses maps uploadStatus/privacyStatus by id", async () => {
  mock(() => ({ json: { items: [{ id: "V1", status: { privacyStatus: "private", uploadStatus: "processed" } }] } }));
  const m = await getVideoStatuses("AT", ["V1", "V2"]);
  assert.equal(m.get("V1")?.privacyStatus, "private");
  assert.equal(m.has("V2"), false);
});

test("token-endpoint invalid_grant surfaces as reason invalid_grant", async () => {
  mock(() => ({ status: 400, json: { error: "invalid_grant", error_description: "Token has been expired or revoked." } }));
  await assert.rejects(
    refreshAccessToken({ clientId: "c", clientSecret: "s", refreshToken: "r" }),
    (e: unknown) => e instanceof YouTubeError && (e as YouTubeError & { reason?: string }).reason === "invalid_grant",
  );
});
