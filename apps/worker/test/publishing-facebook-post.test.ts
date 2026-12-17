/**
 * Facebook feed posts (text/link/photos) never double-post after an unclear
 * result. Graph API is mocked; Prisma is an in-memory double.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { processPublishJob } from "../src/processors/publishing.processor";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
process.env.MEDIA_PUBLIC_BASE_URL = "https://cdn.example.com";
const TOKEN_CIPHER = encryptSecret("PAGE_TOKEN");

function makeFake(seed: { phase?: string | null; phaseAt?: Date; caption?: string; firstComment?: string } = {}) {
  const post = { id: "post1", status: "PROCESSING" };
  const target = {
    id: "t1", postId: "post1", status: "PROCESSING",
    providerOptions: { kind: "text", scheduledAt: null, firstComment: seed.firstComment ?? null },
    socialProfile: { providerProfileId: "PAGE1", metadata: { tokenCiphertext: TOKEN_CIPHER }, socialAccount: { id: "acc1", provider: "FACEBOOK", status: "ACTIVE" } },
    post: { id: "post1", caption: seed.caption ?? "Hello Page", createdAt: new Date(Date.now() - 60_000), media: [] },
  };
  const job: any = {
    id: "job1", status: seed.phase ? "NEEDS_RECONCILIATION" : "QUEUED", result: null, attempts: 0,
    phase: seed.phase ?? null, phaseAt: seed.phaseAt ?? null, providerContainerId: null, createdAt: new Date(), postTarget: target,
  };
  const results: any[] = [];
  const prisma: any = {
    publishJob: { findUnique: async () => job, update: async ({ data }: any) => { Object.assign(job, data); return job; } },
    postTarget: { update: async ({ data }: any) => { Object.assign(target, data); return target; }, findMany: async () => [target] },
    post: { update: async ({ data }: any) => { Object.assign(post, data); return post; } },
    publishingResult: { create: async ({ data }: any) => { results.push(data); return data; } },
    publishAttempt: { create: async () => ({}) },
    socialAccount: { update: async () => ({}) },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  return { prisma, job, target, results };
}

type R = { status?: number; json?: unknown } | (() => never);
function graph(opts: { feed: (n: number) => R; published?: () => unknown[] }) {
  const s = { feedPosts: 0, comments: 0, calls: [] as string[] };
  (globalThis as any).fetch = async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    s.calls.push(`${method} ${u.pathname}`);
    let r: R;
    if (method === "POST" && u.pathname.endsWith("/feed")) r = opts.feed(++s.feedPosts);
    else if (method === "POST" && u.pathname.endsWith("/comments")) { s.comments++; r = { json: { id: "c1" } }; }
    else if (method === "GET" && u.pathname.endsWith("/published_posts")) r = { json: { data: opts.published?.() ?? [] } };
    else r = { json: {} };
    if (typeof r === "function") return r();
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json ?? {} } as unknown as Response;
  };
  return s;
}
const recent = (message: string) => [{ id: "PAGE1_999", message, created_time: new Date().toISOString(), permalink_url: "https://facebook.com/p/999" }];

test("clean publish: one /feed call, phase confirmed", async () => {
  const f = makeFake();
  const s = graph({ feed: () => ({ json: { id: "PAGE1_1" } }) });
  const r = await processPublishJob(f.prisma, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(s.feedPosts, 1);
  assert.equal(f.results[0].providerPostId, "PAGE1_1");
});

test("HTTP 500 after posting, post found on the Page → recorded, no second /feed, first comment skipped", async () => {
  const f = makeFake({ firstComment: "first!" });
  const s = graph({ feed: () => ({ status: 500, json: { error: { message: "unknown", code: 1 } } }), published: () => recent("Hello Page") });
  const r = await processPublishJob(f.prisma, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(s.feedPosts, 1);
  assert.equal(f.results[0].providerPostId, "PAGE1_999");
  assert.equal(f.results[0].responseMetadata.permalink, "https://facebook.com/p/999");
  assert.equal(s.comments, 0, "an earlier run may already have commented");
});

test("network error and no matching post → parked (fb_post_started), never re-posted by a retry", async () => {
  const f = makeFake();
  const s = graph({ feed: () => () => { throw new TypeError("fetch failed"); }, published: () => recent("Some other post") });
  const r = await processPublishJob(f.prisma, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(f.job.phase, "fb_post_started");
  // The reconciler re-runs it: it only looks.
  const r2 = await processPublishJob(f.prisma, "job1");
  assert.equal(r2.status, "needs_reconciliation");
  assert.equal(s.feedPosts, 1);
});

test("parked job: post appears later → recorded without posting", async () => {
  const f = makeFake({ phase: "fb_post_started", phaseAt: new Date(Date.now() - 60_000) });
  const s = graph({ feed: () => ({ json: { id: "SHOULD_NOT" } }), published: () => recent("Hello Page") });
  const r = await processPublishJob(f.prisma, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(s.feedPosts, 0);
});

test("parked job past the grace window with no post → FAILED as safe to publish again", async () => {
  const f = makeFake({ phase: "fb_post_started", phaseAt: new Date(Date.now() - 3600_000) });
  const s = graph({ feed: () => ({ json: { id: "SHOULD_NOT" } }) });
  const r = await processPublishJob(f.prisma, "job1");
  assert.equal(r.status, "failed");
  assert.match(r.error ?? "", /safe/);
  assert.equal(f.job.phase, null);
  assert.equal(s.feedPosts, 0);
});

test("parked job with an empty message is never auto-failed (can't be matched safely)", async () => {
  const f = makeFake({ phase: "fb_post_started", phaseAt: new Date(Date.now() - 3600_000), caption: "" });
  graph({ feed: () => ({ json: { id: "x" } }) });
  const r = await processPublishJob(f.prisma, "job1");
  assert.equal(r.status, "needs_reconciliation");
});

test("definitive 4xx rejection resets the phase (a later retry may post)", async () => {
  const f = makeFake();
  graph({ feed: () => ({ status: 400, json: { error: { message: "Invalid parameter", code: 100 } } }) });
  const r = await processPublishJob(f.prisma, "job1");
  assert.equal(r.status, "failed");
  assert.equal(f.job.phase, null);
  assert.equal(f.job.status, "FAILED");
});
