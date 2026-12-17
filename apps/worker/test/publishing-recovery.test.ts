/**
 * Crash-recovery tests for the Instagram publish orchestration in
 * processPublishJob. The Graph API is MOCKED (fetch) and Prisma is replaced by
 * an in-memory double — this is NOT a live Instagram integration and does not
 * prove real-world publishing. It verifies our duplicate-safe control flow:
 * the persisted `phase` decides whether a prior attempt may already have
 * reached Meta, and an ambiguous/unknown reconciliation NEVER re-publishes.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { processPublishJob } from "../src/processors/publishing.processor";

process.env.TOKEN_ENCRYPTION_KEY =
  process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64); // 32 bytes hex (test only)
process.env.MEDIA_PUBLIC_BASE_URL = "https://cdn.example.com"; // HTTPS media for IG

const TOKEN_CIPHER = encryptSecret("PAGE_TOKEN");

type JobSeed = {
  phase?: string | null;
  providerContainerId?: string | null;
  status?: string;
};

/** Minimal in-memory Prisma double recording the writes the processor makes. */
function makeFake(seed: JobSeed) {
  const post = { id: "post1", status: "PROCESSING" };
  const target = {
    id: "tgt1",
    postId: "post1",
    status: "PROCESSING",
    providerOptions: { kind: "photos", scheduledAt: null },
    socialProfile: {
      providerProfileId: "IGUSER",
      metadata: { tokenCiphertext: TOKEN_CIPHER },
      socialAccount: { provider: "INSTAGRAM" },
    },
    post: {
      id: "post1",
      media: [{ mediaAsset: { objectKey: "k.jpg", mimeType: "image/jpeg" } }],
    },
  };
  const job: Record<string, unknown> = {
    id: "job1",
    status: seed.status ?? "QUEUED",
    result: null,
    attempts: 0,
    phase: seed.phase ?? null,
    providerContainerId: seed.providerContainerId ?? null,
    postTarget: target,
  };
  const results: Record<string, unknown>[] = [];
  const attempts: Record<string, unknown>[] = [];

  const prisma = {
    publishJob: {
      findUnique: async () => job,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(job, data);
        return job;
      },
    },
    postTarget: {
      update: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(target, data);
        return target;
      },
      findMany: async () => [target],
    },
    post: {
      update: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(post, data);
        return post;
      },
    },
    publishingResult: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        results.push(data);
        return data;
      },
    },
    publishAttempt: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        attempts.push(data);
        return data;
      },
    },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };

  return { prisma, job, target, post, results, attempts };
}

type Resp = { status?: number; json: unknown } | (() => never);

/** Mock the Graph API; records whether media_publish was ever POSTed. */
function mockGraph(handler: (path: string, method: string) => Resp) {
  const state = { publishCalled: 0, calls: [] as string[] };
  (globalThis as { fetch: unknown }).fetch = async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const path = u.pathname;
    state.calls.push(`${method} ${path}`);
    if (method === "POST" && path.endsWith("/media_publish")) state.publishCalled++;
    const r = handler(path, method);
    if (typeof r === "function") return r();
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.json } as unknown as Response;
  };
  return state;
}

/* 0. Baseline: a fresh job builds a container and publishes once. */
test("fresh job: builds container, publishes once, stores real media id", async () => {
  const f = makeFake({ phase: null, providerContainerId: null });
  const g = mockGraph((path, method) => {
    if (method === "POST" && path.endsWith("/media")) return { json: { id: "cNEW" } };
    if (method === "POST" && path.endsWith("/media_publish")) return { json: { id: "MEDIA_1" } };
    if (method === "GET") return { json: { permalink: "https://instagram.com/p/MEDIA_1" } };
    return { json: {} };
  });
  const r = await processPublishJob(f.prisma as never, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(g.publishCalled, 1);
  assert.equal(f.results[0]!.providerPostId, "MEDIA_1");
  assert.equal(f.job.status, "SUCCEEDED");
  assert.equal(f.job.phase, "confirmed");
});

/* 1. Crash BEFORE media_publish was sent (container ready) → publishes now. */
test("crash before publish (phase=container_ready): reuses container, publishes", async () => {
  const f = makeFake({ phase: "container_ready", providerContainerId: "cR" });
  const g = mockGraph((path, method) => {
    if (method === "GET") return { json: { status_code: "FINISHED" } };
    if (method === "POST" && path.endsWith("/media_publish")) return { json: { id: "MEDIA_2" } };
    return { json: {} };
  });
  const r = await processPublishJob(f.prisma as never, "job1");
  assert.equal(r.status, "succeeded");
  assert.equal(g.publishCalled, 1);
  assert.equal(f.results[0]!.providerPostId, "MEDIA_2");
});

/* 2. Crash AFTER Meta received media_publish (phase=publish_started) and it
 *    actually published → recover WITHOUT re-publishing. */
test("crash after publish received (phase=publish_started) + PUBLISHED → recovered, no re-publish", async () => {
  const f = makeFake({ phase: "publish_started", providerContainerId: "cP" });
  const g = mockGraph((_p, method) => {
    if (method === "GET") return { json: { status_code: "PUBLISHED" } };
    return { json: {} };
  });
  const r = await processPublishJob(f.prisma as never, "job1");
  assert.equal(r.status, "recovered");
  assert.equal(g.publishCalled, 0); // never re-sent
  assert.equal(f.results[0]!.providerPostId, null); // no fake media id
  assert.equal(f.results[0]!.publishedAt, null); // real publication time unknown — never fabricated
  assert.equal((f.results[0]!.responseMetadata as { recovered?: boolean }).recovered, true);
  assert.equal((f.results[0]!.responseMetadata as { recoveredContainerId?: string }).recoveredContainerId, "cP");
  assert.ok((f.results[0]!.responseMetadata as { reconciledAt?: string }).reconciledAt, "reconciledAt recorded");
  assert.equal(f.job.status, "SUCCEEDED");
  assert.equal(f.job.phase, "recovered");
});

/* 3. Successful publish with a LOST response (inline ambiguous) → reconcile
 *    PUBLISHED → recovered, not double-published. */
test("lost response at publish → AmbiguousPublishError → reconcile PUBLISHED → recovered", async () => {
  const f = makeFake({ phase: null, providerContainerId: null });
  const g = mockGraph((path, method) => {
    if (method === "POST" && path.endsWith("/media")) return { json: { id: "cL" } };
    if (method === "POST" && path.endsWith("/media_publish")) return () => { throw new TypeError("socket hang up"); };
    if (method === "GET") return { json: { status_code: "PUBLISHED" } };
    return { json: {} };
  });
  const r = await processPublishJob(f.prisma as never, "job1");
  assert.equal(r.status, "recovered");
  assert.equal(g.publishCalled, 1); // attempted exactly once
  assert.equal(f.results[0]!.providerPostId, null);
  assert.equal((f.results[0]!.responseMetadata as { recovered?: boolean }).recovered, true);
});

/* 4. Reconciliation returns PUBLISHED on a parked (phase=ambiguous) job. */
test("retry of ambiguous job, reconciliation PUBLISHED → recovered", async () => {
  const f = makeFake({ phase: "ambiguous", providerContainerId: "cA", status: "NEEDS_RECONCILIATION" });
  const g = mockGraph((_p, method) => {
    if (method === "GET") return { json: { status_code: "PUBLISHED" } };
    return { json: {} };
  });
  const r = await processPublishJob(f.prisma as never, "job1");
  assert.equal(r.status, "recovered");
  assert.equal(g.publishCalled, 0);
});

/* 5. Reconciliation still FINISHED → do NOT re-publish; stay NEEDS_RECONCILIATION. */
test("phase=publish_started + container FINISHED → NEEDS_RECONCILIATION, no re-publish", async () => {
  const f = makeFake({ phase: "publish_started", providerContainerId: "cF" });
  const g = mockGraph((_p, method) => {
    if (method === "GET") return { json: { status_code: "FINISHED" } };
    return { json: {} };
  });
  const r = await processPublishJob(f.prisma as never, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(g.publishCalled, 0); // the critical guarantee
  assert.equal(f.job.status, "NEEDS_RECONCILIATION");
  assert.equal(f.job.phase, "ambiguous");
  assert.equal(f.results.length, 0); // nothing recorded as published
});

/* 6. Reconciliation API unavailable (status lookup throws) → NEEDS_RECONCILIATION. */
test("phase=publish_started + status API unavailable → NEEDS_RECONCILIATION, no re-publish", async () => {
  const f = makeFake({ phase: "publish_started", providerContainerId: "cU" });
  const g = mockGraph((_p, method) => {
    if (method === "GET") return () => { throw new TypeError("ECONNRESET"); };
    return { json: {} };
  });
  const r = await processPublishJob(f.prisma as never, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(g.publishCalled, 0);
  assert.equal(f.job.status, "NEEDS_RECONCILIATION");
});

/* 7. Retry after ambiguous, still unresolved (FINISHED) → stays parked, no re-publish. */
test("retry of ambiguous job, still FINISHED → stays NEEDS_RECONCILIATION", async () => {
  const f = makeFake({ phase: "ambiguous", providerContainerId: "c7", status: "NEEDS_RECONCILIATION" });
  const g = mockGraph((_p, method) => {
    if (method === "GET") return { json: { status_code: "FINISHED" } };
    return { json: {} };
  });
  const r = await processPublishJob(f.prisma as never, "job1");
  assert.equal(r.status, "needs_reconciliation");
  assert.equal(g.publishCalled, 0);
  assert.equal(f.job.status, "NEEDS_RECONCILIATION");
});
