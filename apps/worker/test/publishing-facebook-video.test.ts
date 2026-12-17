/**
 * Facebook native video publishing through processPublishJob.
 *
 * MOCKED: the Graph API is replaced by a stateful fetch stub and Prisma by an
 * in-memory double. These tests prove our control flow (confirmation, retry
 * classification, duplicate protection). They are NOT a live Facebook Page
 * publishing test — that needs a real Page token and is done manually.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { processPublishJob } from "../src/processors/publishing.processor";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
process.env.MEDIA_PUBLIC_BASE_URL = "https://cdn.example.com";
process.env.FB_VIDEO_POLL_MS = "1";
process.env.FB_VIDEO_CONFIRM_MS = "200";
const TOKEN_CIPHER = encryptSecret("PAGE_TOKEN");

function makeFake(seed: { phase?: string | null; providerContainerId?: string | null; status?: string; scheduledAt?: number | null; kind?: string } = {}) {
  const post = { id: "post1", status: "PROCESSING" };
  const account = { id: "acct1", provider: "FACEBOOK", status: "ACTIVE" };
  const target = {
    id: "tgt1", postId: "post1", status: "PROCESSING",
    providerOptions: { kind: seed.kind ?? "video", scheduledAt: seed.scheduledAt ?? null, title: "My clip" },
    socialProfile: { providerProfileId: "PAGE1", metadata: { tokenCiphertext: TOKEN_CIPHER }, socialAccount: account },
    post: {
      id: "post1", caption: "Hello video", createdAt: new Date(),
      media: [{ mediaAsset: { objectKey: "workspaces/w/v.mp4", mimeType: "video/mp4" } }],
    },
  };
  const job: Record<string, any> = {
    id: "job1", status: seed.status ?? "QUEUED", result: null, attempts: 0,
    phase: seed.phase ?? null, providerContainerId: seed.providerContainerId ?? null, postTarget: target,
  };
  const results: Record<string, any>[] = [];
  const prisma = {
    publishJob: {
      findUnique: async () => job,
      update: async ({ data }: any) => { Object.assign(job, data); return job; },
    },
    postTarget: {
      update: async ({ data }: any) => { Object.assign(target, data); return target; },
      findMany: async () => [target],
    },
    post: { update: async ({ data }: any) => { Object.assign(post, data); return post; } },
    publishingResult: { create: async ({ data }: any) => { results.push(data); return data; } },
    publishAttempt: { create: async ({ data }: any) => data },
    socialAccount: { update: async ({ data }: any) => { Object.assign(account, data); return account; } },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  return { prisma, job, target, post, results, account };
}

type R = { status?: number; json: unknown } | "network";
function mockGraph(opts: {
  upload: (n: number) => R;
  videoStatus?: () => unknown; // body for GET /{video}
  pageVideos?: () => unknown; // body for GET /{page}/videos
}) {
  const state = { uploads: 0, uploadBodies: [] as string[], calls: [] as string[] };
  const reply = (r: Exclude<R, "network">) =>
    ({ ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json }) as unknown as Response;
  (globalThis as { fetch: unknown }).fetch = async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    state.calls.push(`${method} ${u.pathname}`);
    if (method === "POST" && u.pathname.endsWith("/PAGE1/videos")) {
      state.uploads++;
      state.uploadBodies.push(String(init?.body ?? ""));
      const r = opts.upload(state.uploads);
      if (r === "network") throw new TypeError("fetch failed: socket hang up");
      return reply(r);
    }
    if (method === "GET" && u.pathname.endsWith("/PAGE1/videos")) {
      return reply({ json: opts.pageVideos?.() ?? { data: [] } });
    }
    if (method === "GET") {
      return reply({ json: opts.videoStatus?.() ?? { status: { video_status: "ready" }, permalink_url: "/PAGE1/videos/V1/", created_time: "2026-12-17T10:00:00+0000" } });
    }
    throw new Error(`unexpected ${method} ${u.pathname}`);
  };
  return state;
}

const READY = { status: { video_status: "ready" }, permalink_url: "/PAGE1/videos/V1/", created_time: "2026-12-17T10:00:00+0000" };

test("native video: uploads once to /{page}/videos, confirms processing, stores real id + permalink + time", async () => {
  const f = makeFake();
  const g = mockGraph({ upload: () => ({ json: { id: "V1" } }), videoStatus: () => READY });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(g.uploads, 1);
  assert.match(g.uploadBodies[0]!, /file_url=https%3A%2F%2Fcdn\.example\.com%2Fworkspaces%2Fw%2Fv\.mp4/);
  assert.ok(!g.calls.some((c) => c.includes("/feed")), "never uses /feed link publishing");
  assert.equal(f.job.status, "SUCCEEDED");
  assert.equal(f.target.status, "PUBLISHED");
  assert.equal(f.results[0]!.providerPostId, "V1");
  assert.equal(f.results[0]!.responseMetadata.permalink, "https://www.facebook.com/PAGE1/videos/V1/");
  assert.equal(new Date(f.results[0]!.publishedAt).toISOString(), "2026-12-17T10:00:00.000Z");
});

test("not reported as published while Facebook is still processing → parked with the video id, no re-upload", async () => {
  const f = makeFake();
  const g = mockGraph({ upload: () => ({ json: { id: "V2" } }), videoStatus: () => ({ status: { video_status: "processing" } }) });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(f.job.status, "NEEDS_RECONCILIATION");
  assert.equal(f.job.providerContainerId, "V2");
  assert.equal(f.target.status, "PROCESSING");
  assert.equal(f.results.length, 0, "no success recorded");
  // Running again (e.g. after a worker restart) only re-checks; it does not upload again.
  f.job.status = "QUEUED";
  mockGraph({ upload: () => { throw new Error("must not upload again"); }, videoStatus: () => READY });
  const again = await processPublishJob(f.prisma as any, "job1");
  assert.equal(again.status, "succeeded");
  assert.equal(g.uploads, 1);
});

test("Facebook rejects the video during processing → FAILED, permanent (no retry)", async () => {
  const f = makeFake();
  mockGraph({
    upload: () => ({ json: { id: "V3" } }),
    videoStatus: () => ({ status: { video_status: "error", processing_phase: { status: "error", errors: [{ message: "Unsupported codec" }] } } }),
  });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "failed");
  assert.match(f.job.lastError, /Unsupported codec/);
  assert.equal(f.target.status, "FAILED");
});

test("definite API rejection (HTTP 400, code 100) → FAILED permanently, phase reset", async () => {
  const f = makeFake();
  const g = mockGraph({ upload: () => ({ status: 400, json: { error: { message: "Invalid parameter", code: 100 } } }) });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "failed");
  assert.equal(g.uploads, 1);
  assert.equal(f.job.phase, null);
});

test("rate limit (code 4) → thrown for a backed-off retry; the retry uploads (request was not accepted)", async () => {
  const f = makeFake();
  const g = mockGraph({
    upload: (n) => (n === 1 ? { status: 400, json: { error: { message: "Application request limit reached", code: 4 } } } : { json: { id: "V4" } }),
    videoStatus: () => READY,
  });
  await assert.rejects(processPublishJob(f.prisma as any, "job1"), /request limit/);
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(g.uploads, 2);
});

test("unclear upload result (network error) → finds the uploaded video on the Page, no second upload", async () => {
  const f = makeFake();
  const g = mockGraph({
    upload: () => "network",
    pageVideos: () => ({ data: [{ id: "V5", description: "Hello video", title: "My clip" }] }),
    videoStatus: () => READY,
  });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(g.uploads, 1);
  assert.equal(f.results[0]!.providerPostId, "V5");
});

test("unclear upload result and no matching video → NEEDS_RECONCILIATION, never re-uploaded", async () => {
  const f = makeFake();
  const g = mockGraph({ upload: () => "network", pageVideos: () => ({ data: [] }) });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(f.job.status, "NEEDS_RECONCILIATION");
  // A retry after a crash/ambiguity looks the video up again instead of uploading.
  f.job.status = "QUEUED";
  const again = await processPublishJob(f.prisma as any, "job1");
  assert.equal(again.status, "needs_reconciliation");
  assert.equal(g.uploads, 1, "exactly one upload ever sent");
});

test("HTTP 5xx on upload is treated as unclear, not as a safe retry", async () => {
  const f = makeFake();
  const g = mockGraph({ upload: () => ({ status: 503, json: { error: { message: "Service unavailable", code: 2 } } }), pageVideos: () => ({ data: [] }) });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(g.uploads, 1);
});

test("duplicate protection: an already-succeeded job is skipped with zero Graph calls", async () => {
  const f = makeFake({ status: "SUCCEEDED" });
  const g = mockGraph({ upload: () => ({ json: { id: "X" } }) });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "skipped");
  assert.equal(g.calls.length, 0);
});

test("scheduled video: sent with published=false + scheduled_publish_time; target SCHEDULED; no fake publish time", async () => {
  const at = Math.floor(Date.now() / 1000) + 3600;
  const f = makeFake({ scheduledAt: at });
  const g = mockGraph({ upload: () => ({ json: { id: "V6" } }), videoStatus: () => READY });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "succeeded");
  assert.match(g.uploadBodies[0]!, /published=false/);
  assert.match(g.uploadBodies[0]!, new RegExp(`scheduled_publish_time=${at}`));
  assert.equal(f.target.status, "SCHEDULED");
  assert.equal(f.results[0]!.publishedAt, null);
});

test("expired token (code 190) → FAILED and the account is marked EXPIRED for reconnection", async () => {
  const f = makeFake();
  mockGraph({ upload: () => ({ status: 401, json: { error: { message: "Error validating access token", code: 190 } } }) });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "failed");
  assert.equal(f.account.status, "EXPIRED");
});
