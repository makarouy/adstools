/**
 * Worker dispatch tests for TikTok. OAuth + Content Posting API + storage are
 * mocked; Prisma is an in-memory double. Verifies token refresh, the
 * init→upload→poll flow, PUBLISHED status, and that an upload failure is a
 * non-retryable failure (no duplicate post).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { processPublishJob } from "../src/processors/publishing.processor";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
process.env.MEDIA_PUBLIC_BASE_URL = "https://cdn.example.com";
process.env.TIKTOK_CLIENT_KEY = "ck";
process.env.TIKTOK_CLIENT_SECRET = "cs";
const REFRESH_CIPHER = encryptSecret("RT");

function makeFake(scheduledAt: number | null = null) {
  const post = { id: "post1", status: "PROCESSING" };
  const target = {
    id: "t1", postId: "post1", status: "PROCESSING",
    providerOptions: { kind: "video", title: "Clip", scheduledAt },
    socialProfile: {
      providerProfileId: "OID", metadata: { openId: "OID" },
      socialAccount: { id: "acc1", provider: "TIKTOK", refreshCiphertext: REFRESH_CIPHER },
    },
    post: { id: "post1", caption: "hello", media: [{ mediaAsset: { objectKey: "v.mp4", mimeType: "video/mp4" } }] },
  };
  const job: any = { id: "job1", status: "QUEUED", result: null, attempts: 0, phase: null, providerContainerId: null, postTarget: target };
  const results: any[] = [];
  const accountUpdates: any[] = [];
  const prisma: any = {
    publishJob: { findUnique: async () => job, update: async ({ data }: any) => { Object.assign(job, data); return job; } },
    postTarget: { update: async ({ data }: any) => { Object.assign(target, data); return target; }, findMany: async () => [target] },
    post: { update: async ({ data }: any) => { Object.assign(post, data); return post; } },
    publishingResult: { create: async ({ data }: any) => { results.push(data); return data; } },
    publishAttempt: { create: async () => ({}) },
    socialAccount: { update: async ({ data }: any) => { accountUpdates.push(data); return data; } },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  return { prisma, job, target, post, results, accountUpdates };
}

type R = { status?: number; json?: unknown; body?: unknown; headers?: Record<string, string> } | (() => never);
function mock(handler: (url: string, method: string) => R) {
  const calls: string[] = [];
  (globalThis as any).fetch = async (input: URL | string, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url}`);
    const r = handler(url, method);
    if (typeof r === "function") return r();
    const headers = new Map(Object.entries(r.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, body: "body" in r ? r.body : undefined,
      headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null }, json: async () => r.json ?? {} } as unknown as Response;
  };
  return calls;
}

function graph(extra?: (u: string, m: string) => R) {
  return mock((url, method) => {
    if (url.includes("/oauth/token/")) return { json: { access_token: "AT", refresh_token: "RT2", expires_in: 86400 } };
    if (url.startsWith("https://cdn.example.com/")) return { status: 200, body: "VIDEOBYTES", headers: { "content-length": "9" } };
    const e = extra?.(url, method);
    if (e) return e;
    if (url.endsWith("/video/init/")) return { json: { data: { publish_id: "PUB1", upload_url: "https://up.tiktok/u1" }, error: { code: "ok" } } };
    if (method === "PUT") return { status: 200, json: {} };
    if (url.endsWith("/status/fetch/")) return { json: { data: { status: "PUBLISH_COMPLETE" }, error: { code: "ok" } } };
    return { json: {} };
  });
}

test("TikTok: refresh → upload → poll complete → PUBLISHED with publish_id", async () => {
  const f = makeFake(null);
  graph();
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(f.results[0].providerPostId, "PUB1");
  assert.equal(f.job.status, "SUCCEEDED");
  assert.equal(f.target.status, "PUBLISHED");
  assert.ok(f.accountUpdates.length >= 1, "token persisted");
});

test("TikTok upload failure after init (PUT 500) → parked with publish_id, uploaded once, no result", async () => {
  const f = makeFake(null);
  const calls = graph((_u, m) => (m === "PUT" ? { status: 500, json: {} } : undefined));
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(f.results.length, 0);
  assert.equal(f.job.status, "NEEDS_RECONCILIATION");
  assert.equal(f.job.phase, "tt_publish_started");
  assert.equal(f.job.providerContainerId, "PUB1");
  assert.equal(calls.filter((c) => c.startsWith("PUT ")).length, 1, "uploaded once, not retried");
});

function parked(f: ReturnType<typeof makeFake>, ageMs = 60_000) {
  Object.assign(f.job, { status: "NEEDS_RECONCILIATION", phase: "tt_publish_started", providerContainerId: "PUB1", phaseAt: new Date(Date.now() - ageMs), createdAt: new Date() });
}

test("TikTok re-run with a publish_id checks status only and records success", async () => {
  const f = makeFake(null);
  parked(f);
  const calls = graph((u) => (u.endsWith("/status/fetch/") ? { json: { data: { status: "PUBLISH_COMPLETE", publicaly_available_post_id: [7123] }, error: { code: "ok" } } } : undefined));
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(f.results[0].providerPostId, "PUB1");
  assert.equal(f.results[0].responseMetadata.tiktokPostId, "7123");
  assert.equal(calls.filter((c) => c.endsWith("/video/init/") || c.startsWith("PUT ")).length, 0, "never posts again");
});

test("TikTok re-run: still processing → stays parked", async () => {
  const f = makeFake(null);
  parked(f);
  graph((u) => (u.endsWith("/status/fetch/") ? { json: { data: { status: "PROCESSING_DOWNLOAD" }, error: { code: "ok" } } } : undefined));
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(f.job.providerContainerId, "PUB1");
});

test("TikTok re-run: TikTok reports FAILED → job FAILED, phase cleared", async () => {
  const f = makeFake(null);
  parked(f);
  graph((u) => (u.endsWith("/status/fetch/") ? { json: { data: { status: "FAILED", fail_reason: "file_format_check_failed" }, error: { code: "ok" } } } : undefined));
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "failed");
  assert.match(r.error ?? "", /file_format_check_failed/);
  assert.equal(f.job.phase, null);
});

test("TikTok re-run: bytes never arrived (PROCESSING_UPLOAD past the grace window) → FAILED as safe to publish again", async () => {
  const f = makeFake(null);
  parked(f, 3 * 3600_000);
  graph((u) => (u.endsWith("/status/fetch/") ? { json: { data: { status: "PROCESSING_UPLOAD" }, error: { code: "ok" } } } : undefined));
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "failed");
  assert.match(r.error ?? "", /safe/);
});

test("TikTok status check failing on a parked job keeps it parked (not FAILED)", async () => {
  const f = makeFake(null);
  parked(f);
  graph((u) => (u.endsWith("/status/fetch/") ? { status: 500, json: { error: { code: "internal_error", message: "boom" } } } : undefined));
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "needs_reconciliation");
});

test("TikTok init failure (before any publish_id) is an ordinary failure, nothing parked", async () => {
  const f = makeFake(null);
  graph((u) => (u.endsWith("/video/init/") ? { status: 200, json: { error: { code: "spam_risk_too_many_posts", message: "x" } } } : undefined));
  await processPublishJob(f.prisma as any, "job1").catch(() => undefined);
  assert.equal(f.job.status, "FAILED");
  assert.equal(f.job.phase, null);
  assert.match(f.job.lastError, /spam_risk_too_many_posts/);
});
