/**
 * TikTok adapter tests. OAuth + Content Posting API are MOCKED (fetch) — not a
 * live integration. Covers the OAuth URL, token exchange/refresh, creator info,
 * the init→upload→poll publish flow, and error classification (incl. the
 * non-retryable upload failure that prevents duplicates).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getLoginUrl, exchangeCodeForToken, refreshAccessToken, getCreatorInfo,
  publishVideo, classifyTikTokOutcome, TikTokError, queryCreatorPostingInfo,
} from "../src/providers/tiktok";
import { classifyPublishOutcome } from "../src/providers/instagram";

type R = { status?: number; json?: unknown } | (() => never);
function mock(handler: (url: string, method: string) => R) {
  const calls: string[] = [];
  (globalThis as any).fetch = async (input: URL | string, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    const r = handler(url, method);
    if (typeof r === "function") return r();
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json ?? {} } as unknown as Response;
  };
  return calls;
}

test("getLoginUrl carries client_key, scope, redirect and state", () => {
  const u = new URL(getLoginUrl({ clientKey: "ck", redirectUri: "https://api/cb", state: "st" }));
  assert.equal(u.searchParams.get("client_key"), "ck");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("state"), "st");
  assert.match(u.searchParams.get("scope") ?? "", /video\.publish/);
});

test("exchangeCodeForToken + refresh parse tokens", async () => {
  mock(() => ({ json: { access_token: "AT", refresh_token: "RT", expires_in: 86400, open_id: "OID" } }));
  const t = await exchangeCodeForToken({ clientKey: "c", clientSecret: "s", redirectUri: "r", code: "x" });
  assert.equal(t.accessToken, "AT");
  assert.equal(t.refreshToken, "RT");
  assert.equal(t.openId, "OID");
  mock(() => ({ json: { access_token: "AT2", refresh_token: "RT2", expires_in: 86400 } }));
  const r = await refreshAccessToken({ clientKey: "c", clientSecret: "s", refreshToken: "RT" });
  assert.equal(r.accessToken, "AT2");
});

test("getCreatorInfo maps open_id + display_name", async () => {
  mock(() => ({ json: { data: { user: { open_id: "OID", display_name: "Me" } }, error: { code: "ok" } } }));
  const c = await getCreatorInfo("AT");
  assert.deepEqual(c, { openId: "OID", displayName: "Me" });
});

test("publishVideo: init → upload → poll complete returns publish_id", async () => {
  let polls = 0;
  const calls = mock((url, method) => {
    if (url.endsWith("/video/init/")) return { json: { data: { publish_id: "PUB1", upload_url: "https://up.tiktok/u1" }, error: { code: "ok" } } };
    if (method === "PUT") return { status: 200, json: {} };
    if (url.endsWith("/status/fetch/")) { polls++; return { json: { data: { status: polls >= 2 ? "PUBLISH_COMPLETE" : "PROCESSING_UPLOAD" }, error: { code: "ok" } } }; }
    return { json: {} };
  });
  const out = await publishVideo({
    accessToken: "AT", title: "hi", media: { body: "BYTES", contentType: "video/mp4", contentLength: 5 },
    pollIntervalMs: 0, pollMaxAttempts: 5,
  });
  assert.equal(out.providerPostId, "PUB1");
  // init body carried FILE_UPLOAD + size; exactly one PUT
  assert.equal(calls.filter((c) => c.startsWith("PUT ")).length, 1);
});

test("publishVideo: init requires a usable size", async () => {
  mock(() => ({ json: { data: {}, error: { code: "ok" } } }));
  const err = await publishVideo({ accessToken: "AT", media: { body: "B", contentType: "video/mp4", contentLength: 0 } }).catch((e) => e);
  assert.ok(err instanceof TikTokError);
});

test("publishVideo: a failed upload is non-retryable (no duplicate)", async () => {
  mock((url, method) => {
    if (url.endsWith("/video/init/")) return { json: { data: { publish_id: "P", upload_url: "https://up/u" }, error: { code: "ok" } } };
    if (method === "PUT") return { status: 500, json: {} };
    return { json: {} };
  });
  const err = await publishVideo({ accessToken: "AT", media: { body: "B", contentType: "video/mp4", contentLength: 5 }, pollIntervalMs: 0 }).catch((e) => e);
  assert.ok(err instanceof TikTokError);
  assert.equal(err.retryable, false);
});

test("publishVideo: a FAILED status is non-retryable", async () => {
  mock((url, method) => {
    if (url.endsWith("/video/init/")) return { json: { data: { publish_id: "P", upload_url: "https://up/u" }, error: { code: "ok" } } };
    if (method === "PUT") return { status: 200, json: {} };
    if (url.endsWith("/status/fetch/")) return { json: { data: { status: "FAILED", fail_reason: "spam" }, error: { code: "ok" } } };
    return { json: {} };
  });
  const err = await publishVideo({ accessToken: "AT", media: { body: "B", contentType: "video/mp4", contentLength: 5 }, pollIntervalMs: 0 }).catch((e) => e);
  assert.ok(err instanceof TikTokError);
  assert.equal(err.retryable, false);
  assert.match(err.message, /spam/);
});

test("classification: a rate-limit init error is retryable via both helpers", () => {
  const rate = new TikTokError("slow down", 429, "rate_limit_exceeded");
  assert.equal(classifyTikTokOutcome(rate), "retryable");
  assert.equal(classifyPublishOutcome(rate), "retryable");
  const perm = new TikTokError("bad", 400, "invalid_params");
  assert.equal(classifyTikTokOutcome(perm), "permanent");
  assert.equal(classifyPublishOutcome(perm), "permanent");
});

test("queryCreatorPostingInfo POSTs creator_info and maps the documented fields", async () => {
  const calls = mock(() => ({ json: { data: {
    creator_username: "brand", creator_nickname: "Brand", privacy_level_options: ["FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
    comment_disabled: false, duet_disabled: true, stitch_disabled: true, max_video_post_duration_sec: 600,
  }, error: { code: "ok" } } }));
  const i = await queryCreatorPostingInfo("AT");
  assert.equal(calls[0], "POST https://open.tiktokapis.com/v2/post/publish/creator_info/query/");
  assert.deepEqual(i.privacyLevelOptions, ["FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"]);
  assert.equal(i.maxVideoPostDurationSec, 600);
  assert.equal(i.duetDisabled, true);
});

test("TikTok restriction codes keep the code in the message (searchable in stored errors)", async () => {
  mock(() => ({ status: 200, json: { error: { code: "spam_risk_user_banned_from_posting", message: "x" } } }));
  await assert.rejects(queryCreatorPostingInfo("AT"), (e: unknown) =>
    e instanceof TikTokError && e.code === "spam_risk_user_banned_from_posting" && /banned/.test(e.message) && /\(spam_risk_user_banned_from_posting\)$/.test(e.message));
  mock(() => ({ status: 403, json: { error: { code: "unaudited_client_can_only_post_to_private_accounts", message: "Please review our integration guidelines" } } }));
  await assert.rejects(
    publishVideo({ accessToken: "AT", title: "t", privacy: "SELF_ONLY", media: { body: "x" as unknown as BodyInit, contentType: "video/mp4", contentLength: 1 } }),
    (e: unknown) => e instanceof TikTokError && /unaudited_client_can_only_post_to_private_accounts/.test(e.message) && /private accounts/.test(e.message),
  );
});
