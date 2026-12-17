/**
 * Worker dispatch tests for YouTube. Google OAuth + Data API + media storage
 * are mocked; Prisma is an in-memory double. Verifies token refresh, the
 * resumable upload, native scheduling status, and that an uncertain upload
 * failure is a non-retryable failure (never a duplicate upload).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { processPublishJob } from "../src/processors/publishing.processor";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
process.env.MEDIA_PUBLIC_BASE_URL = "https://cdn.example.com";
process.env.GOOGLE_CLIENT_ID = "cid";
process.env.GOOGLE_CLIENT_SECRET = "secret";
const REFRESH_CIPHER = encryptSecret("RT");

function makeFake(seed: { scheduledAt?: number | null }) {
  const post = { id: "post1", status: "PROCESSING" };
  const target = {
    id: "t1", postId: "post1", status: "PROCESSING",
    providerOptions: { kind: "video", title: "My Video", scheduledAt: seed.scheduledAt ?? null },
    socialProfile: {
      providerProfileId: "CH1", metadata: { channelId: "CH1" },
      socialAccount: { id: "acc1", provider: "YOUTUBE", refreshCiphertext: REFRESH_CIPHER },
    },
    post: { id: "post1", caption: "hello world", media: [{ mediaAsset: { objectKey: "v.mp4", mimeType: "video/mp4" } }] },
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
    return {
      ok: (r.status ?? 200) < 400, status: r.status ?? 200,
      body: "body" in r ? r.body : undefined,
      headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null },
      json: async () => r.json ?? {},
    } as unknown as Response;
  };
  return calls;
}

function graph(handler?: (u: string, m: string) => R) {
  return mock((url, method) => {
    if (url.includes("oauth2.googleapis.com/token")) return { json: { access_token: "AT", expires_in: 3600 } };
    if (url.startsWith("https://cdn.example.com/")) return { status: 200, body: "VIDEOBYTES", headers: { "content-length": "9" } };
    const extra = handler?.(url, method);
    if (extra) return extra;
    if (method === "POST" && url.includes("/upload/youtube")) return { status: 200, headers: { location: "https://upload.session/s1" } };
    if (method === "PUT") return { status: 200, json: { id: "VIDEO1" } };
    return { json: {} };
  });
}

test("YouTube immediate: refreshes token, uploads, marks PUBLISHED with real video id", async () => {
  const f = makeFake({ scheduledAt: null });
  graph();
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(f.results[0].providerPostId, "VIDEO1");
  assert.equal(f.results[0].responseMetadata.permalink, "https://www.youtube.com/watch?v=VIDEO1");
  assert.notEqual(f.results[0].publishedAt, null);
  assert.equal(f.job.status, "SUCCEEDED");
  assert.equal(f.target.status, "PUBLISHED");
  assert.equal(f.accountUpdates.length, 1, "fresh access token persisted");
});

test("YouTube scheduled: native publishAt → target SCHEDULED, no publishedAt yet", async () => {
  const when = Math.floor(Date.now() / 1000) + 7200;
  const f = makeFake({ scheduledAt: when });
  graph();
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(f.results[0].providerPostId, "VIDEO1");
  assert.equal(f.results[0].publishedAt, null, "native-scheduled → publishedAt null");
  assert.equal(f.target.status, "SCHEDULED");
});

test("YouTube upload failure (PUT 500) → FAILED, not retried, no result", async () => {
  const f = makeFake({ scheduledAt: null });
  const calls = graph((_u, m) => (m === "PUT" ? { status: 500, json: { error: { message: "server" } } } : undefined));
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "failed"); // classifier → permanent (retryable=false), so returned not thrown
  assert.equal(f.results.length, 0);
  assert.equal(f.job.status, "FAILED");
  assert.equal(calls.filter((c) => c.startsWith("PUT ")).length, 1, "upload attempted once, not retried");
});
