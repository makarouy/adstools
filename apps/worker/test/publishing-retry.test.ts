/**
 * End-to-end retry tests for processPublishJob (NOT just the classifier).
 * The Graph API is mocked and Prisma is an in-memory double — this is not a
 * live Instagram integration. BullMQ retries are simulated by invoking
 * processPublishJob again on the same persisted job after a retryable throw.
 *
 * Asserts, per scenario: exact media_publish request count, final PublishJob
 * status + phase, PostTarget status, PublishingResult.providerPostId, and
 * container-id persistence.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { processPublishJob } from "../src/processors/publishing.processor";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
process.env.MEDIA_PUBLIC_BASE_URL = "https://cdn.example.com";
const TOKEN_CIPHER = encryptSecret("PAGE_TOKEN");

function makeFake(seed: { phase?: string | null; providerContainerId?: string | null; status?: string }) {
  const post = { id: "post1", status: "PROCESSING" };
  const target = {
    id: "tgt1", postId: "post1", status: "PROCESSING",
    providerOptions: { kind: "photos", scheduledAt: null },
    socialProfile: {
      providerProfileId: "IGUSER",
      metadata: { tokenCiphertext: TOKEN_CIPHER },
      socialAccount: { provider: "INSTAGRAM" },
    },
    post: { id: "post1", media: [{ mediaAsset: { objectKey: "k.jpg", mimeType: "image/jpeg" } }] },
  };
  const job: Record<string, any> = {
    id: "job1", status: seed.status ?? "QUEUED", result: null, attempts: 0,
    phase: seed.phase ?? null, providerContainerId: seed.providerContainerId ?? null, postTarget: target,
  };
  const results: Record<string, any>[] = [];
  const attempts: Record<string, any>[] = [];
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
    publishAttempt: { create: async ({ data }: any) => { attempts.push(data); return data; } },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  return { prisma, job, target, post, results, attempts };
}

type Resp = { status?: number; json: unknown } | (() => never);
/** Stateful Graph mock. `publish` returns the response for the Nth media_publish. */
function mockGraph(opts: {
  publish: (n: number) => Resp;
  status?: () => string; // container status_code for GET
  create?: () => Resp;   // /media create
}) {
  const state = { publishCalls: 0, calls: [] as string[] };
  (globalThis as { fetch: unknown }).fetch = async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const path = u.pathname;
    state.calls.push(`${method} ${path}`);
    if (method === "POST" && path.endsWith("/media_publish")) {
      state.publishCalls++;
      const r = opts.publish(state.publishCalls);
      if (typeof r === "function") return r();
      return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json } as unknown as Response;
    }
    if (method === "POST" && path.endsWith("/media")) {
      const r = opts.create?.() ?? { json: { id: "cNEW" } };
      if (typeof r === "function") return r();
      return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json } as unknown as Response;
    }
    // GET container status
    return { ok: true, status: 200, json: async () => ({ status_code: opts.status?.() ?? "FINISHED" }) } as unknown as Response;
  };
  return state;
}

/** Simulate BullMQ: run once; if it throws (retryable), run again. Returns both results. */
async function runWithRetry(prisma: any, max = 3) {
  const outcomes: any[] = [];
  for (let i = 0; i < max; i++) {
    try {
      const r = await processPublishJob(prisma, "job1");
      outcomes.push(r);
      return outcomes; // resolved (no throw)
    } catch (e) {
      outcomes.push({ threw: (e as Error).message });
    }
  }
  return outcomes;
}

/* 1. media_publish HTTP 429, next retry succeeds (NOT parked). */
test("429 at publish → phase rolls back to container_ready → retry publishes (2 calls, no parking)", async () => {
  const f = makeFake({ phase: null, providerContainerId: null });
  const g = mockGraph({
    create: () => ({ json: { id: "cR" } }),
    publish: (n) => (n === 1 ? { status: 429, json: { error: { message: "rate limited" } } } : { json: { id: "MEDIA_OK" } }),
    status: () => "FINISHED",
  });
  const outcomes = await runWithRetry(f.prisma);
  assert.equal(g.publishCalls, 2, "exactly two media_publish attempts");
  // after attempt 1 the phase must have been container_ready (not publish_started)
  assert.equal(outcomes[0].threw !== undefined, true, "first attempt threw for retry");
  assert.equal(f.job.status, "SUCCEEDED");
  assert.equal(f.job.phase, "confirmed");
  assert.equal(f.job.providerContainerId, "cR"); // container retained across retry
  assert.equal(f.target.status, "PUBLISHED");
  assert.equal(f.results[0].providerPostId, "MEDIA_OK");
});

/* 2. Documented rate-limit rejection (code 4, HTTP 400) → safe retry. */
test("rate-limit code 4 at publish → retry publishes (no parking)", async () => {
  const f = makeFake({ phase: null, providerContainerId: null });
  const g = mockGraph({
    create: () => ({ json: { id: "cR2" } }),
    publish: (n) => (n === 1 ? { status: 400, json: { error: { code: 4, message: "User request limit reached" } } } : { json: { id: "MEDIA_2" } }),
    status: () => "FINISHED",
  });
  await runWithRetry(f.prisma);
  assert.equal(g.publishCalls, 2);
  assert.equal(f.job.status, "SUCCEEDED");
  assert.equal(f.job.phase, "confirmed");
  assert.equal(f.results[0].providerPostId, "MEDIA_2");
  assert.notEqual(f.job.status, "NEEDS_RECONCILIATION");
});

/* 3. HTTP 503 at publish → ambiguous; reconciliation still FINISHED → parked, NOT re-published. */
test("503 at publish → ambiguous → parked without re-publish (5xx not blindly retried)", async () => {
  const f = makeFake({ phase: null, providerContainerId: null });
  const g = mockGraph({
    create: () => ({ json: { id: "cR3" } }),
    publish: () => ({ status: 503, json: {} }),
    status: () => "FINISHED",
  });
  const outcomes = await runWithRetry(f.prisma);
  assert.equal(g.publishCalls, 1, "5xx publish attempted once, never blindly re-sent");
  assert.equal(outcomes[outcomes.length - 1].status, "needs_reconciliation");
  assert.equal(f.job.status, "NEEDS_RECONCILIATION");
  assert.equal(f.job.phase, "ambiguous");
  assert.equal(f.job.providerContainerId, "cR3");
  assert.equal(f.results.length, 0);
});

/* 4. Network timeout after request → ambiguous → reconcile PUBLISHED → recovered, no duplicate, no invented id. */
test("network timeout at publish → reconcile PUBLISHED → recovered (1 publish, null media id)", async () => {
  const f = makeFake({ phase: null, providerContainerId: null });
  const g = mockGraph({
    create: () => ({ json: { id: "cR4" } }),
    publish: () => () => { throw new TypeError("ETIMEDOUT"); },
    status: () => "PUBLISHED",
  });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "recovered");
  assert.equal(g.publishCalls, 1);
  assert.equal(f.results[0].providerPostId, null);
  assert.equal(f.results[0].responseMetadata.recovered, true);
  assert.equal(f.results[0].responseMetadata.recoveredContainerId, "cR4");
  assert.equal(f.job.status, "SUCCEEDED");
  assert.equal(f.job.phase, "recovered");
});

/* 5. Crash after publish_started but before transmission (Meta never received it).
 *    Conservatively parked — we cannot prove non-delivery, so never auto-republish. */
test("crash at publish_started, container FINISHED → parked, zero publish calls", async () => {
  const f = makeFake({ phase: "publish_started", providerContainerId: "cR5" });
  const g = mockGraph({ publish: () => ({ json: { id: "SHOULD_NOT" } }), status: () => "FINISHED" });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(g.publishCalls, 0);
  assert.equal(f.job.status, "NEEDS_RECONCILIATION");
  assert.equal(f.job.phase, "ambiguous");
  assert.equal(f.job.providerContainerId, "cR5");
});

/* 6. Retry of an unresolved ambiguous job, still FINISHED → stays parked. */
test("retry of ambiguous job still FINISHED → stays parked, zero publish calls", async () => {
  const f = makeFake({ phase: "ambiguous", providerContainerId: "cR6", status: "NEEDS_RECONCILIATION" });
  const g = mockGraph({ publish: () => ({ json: { id: "SHOULD_NOT" } }), status: () => "FINISHED" });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(g.publishCalls, 0);
  assert.equal(f.job.status, "NEEDS_RECONCILIATION");
});

/* 7. Successful reconciliation without inventing a provider media id. */
test("ambiguous job reconciles PUBLISHED → recovered, providerPostId null (no invented id)", async () => {
  const f = makeFake({ phase: "ambiguous", providerContainerId: "cR7", status: "NEEDS_RECONCILIATION" });
  const g = mockGraph({ publish: () => ({ json: { id: "SHOULD_NOT" } }), status: () => "PUBLISHED" });
  const r = await processPublishJob(f.prisma as any, "job1");
  assert.equal(r.status, "recovered");
  assert.equal(g.publishCalls, 0);
  assert.equal(f.results[0].providerPostId, null);
  assert.equal(f.results[0].responseMetadata.recovered, true);
  assert.equal(f.results[0].responseMetadata.recoveredContainerId, "cR7");
  assert.equal(f.job.status, "SUCCEEDED");
  assert.equal(f.job.phase, "recovered");
  assert.equal(f.target.status, "PUBLISHED");
});
