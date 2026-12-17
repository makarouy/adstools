import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueReconciliationPass, recoverStuckImports, recoverStuckJobs } from "../src/processors/reconciliation-scheduler";

test("reconciliation scheduler queues ambiguous Facebook, Instagram, YouTube and TikTok jobs with stable deduplication ids", async () => {
  const calls: Array<{ name: string; data: { publishJobId: string }; options: { jobId: string } }> = [];
  const prisma = {
    publishJob: {
      findMany: async (args: any) => {
        assert.equal(args.where.status, "NEEDS_RECONCILIATION");
        assert.deepEqual(args.where.postTarget.socialProfile.socialAccount.provider.in, ["FACEBOOK", "INSTAGRAM", "YOUTUBE", "TIKTOK"]);
        return [{ id: "fb-job" }, { id: "ig-job" }];
      },
    },
  };
  const queue = {
    add: async (name: string, data: any, options: any) => {
      calls.push({ name, data, options });
      return {} as any;
    },
  };

  const result = await enqueueReconciliationPass(prisma as any, queue as any);
  assert.deepEqual(result, { found: 2, enqueued: 2, failed: 0 });
  assert.deepEqual(calls.map((c) => c.options.jobId), ["reconcile_fb-job", "reconcile_ig-job"]);
  assert.ok(calls.every((c) => c.name === "publish" && c.options.attempts === 1 && c.options.removeOnComplete === true && c.options.removeOnFail === true));
});

test("reconciliation scheduler counts queue failures and continues with remaining jobs", async () => {
  let calls = 0;
  const prisma = {
    publishJob: { findMany: async () => [{ id: "bad-job" }, { id: "good-job" }] },
  };
  const queue = {
    add: async (_name: string, data: any) => {
      calls++;
      if (data.publishJobId === "bad-job") throw new Error("Redis unavailable");
      return {} as any;
    },
  };

  const result = await enqueueReconciliationPass(prisma as any, queue as any);
  assert.deepEqual(result, { found: 2, enqueued: 1, failed: 1 });
  assert.equal(calls, 2);
});


function stuckFixture(rows: any[], live: Record<string, string> = {}) {
  const updates: any[] = [];
  const added: any[] = [];
  const prisma = {
    publishJob: {
      findMany: async (args: any) => {
        assert.deepEqual(args.where.status.in, ["PROCESSING", "QUEUED"]);
        assert.ok(args.where.updatedAt.lt instanceof Date);
        return rows;
      },
      updateMany: async (args: any) => { updates.push(args); return { count: 1 }; },
    },
  };
  const queue = {
    getJob: async (id: string) => (live[id] ? { getState: async () => live[id] } : undefined),
    add: async (name: string, data: any, opts: any) => { added.push({ name, data, opts }); return {}; },
  };
  return { prisma, queue, updates, added };
}
const at = new Date("2026-12-17T10:00:00Z");

test("stuck PROCESSING job whose publish may have started is parked, never re-enqueued", async () => {
  const f = stuckFixture([{ id: "j1", status: "PROCESSING", phase: "fb_post_started", idempotencyKey: "pt_1", scheduledAt: null, updatedAt: at }]);
  const r = await recoverStuckJobs(f.prisma as any, f.queue as any, { stuckMs: 1800_000, now: new Date("2026-12-17T11:00:00Z") });
  assert.deepEqual(r, { checked: 1, parked: 1, requeued: 0, failed: 0 });
  assert.equal(f.updates[0].data.status, "NEEDS_RECONCILIATION");
  assert.deepEqual(f.updates[0].where, { id: "j1", status: "PROCESSING", updatedAt: at });
  assert.equal(f.added.length, 0);
});

test("stuck job that never reached the provider is re-enqueued with a stable id", async () => {
  const f = stuckFixture([{ id: "j2", status: "PROCESSING", phase: "container_ready", idempotencyKey: "pt_2", scheduledAt: null, updatedAt: at }]);
  const r = await recoverStuckJobs(f.prisma as any, f.queue as any, { stuckMs: 1800_000, now: new Date("2026-12-17T11:00:00Z") });
  assert.equal(r.requeued, 1);
  assert.equal(f.updates[0].data.status, "QUEUED");
  assert.equal(f.added[0].opts.jobId, "recover_j2");
});

test("QUEUED job lost from Redis is re-added with its remaining delay", async () => {
  const now = new Date("2026-12-17T11:00:00Z");
  const f = stuckFixture([{ id: "j3", status: "QUEUED", phase: null, idempotencyKey: "pt_3", scheduledAt: new Date("2026-12-17T12:00:00Z"), updatedAt: at }]);
  await recoverStuckJobs(f.prisma as any, f.queue as any, { stuckMs: 1800_000, now });
  assert.equal(f.added[0].opts.delay, 3600_000);
});

test("jobs with a waiting, delayed or running queue entry are left alone", async () => {
  const rows = ["active", "delayed", "waiting"].map((st, i) => ({ id: `k${i}`, status: i ? "QUEUED" : "PROCESSING", phase: null, idempotencyKey: `pt_k${i}`, scheduledAt: null, updatedAt: at }));
  const f = stuckFixture(rows, { pt_k0: "active", pt_k1: "delayed", reconcile_k2: "waiting" });
  const r = await recoverStuckJobs(f.prisma as any, f.queue as any, { stuckMs: 1800_000, now: new Date("2026-12-17T11:00:00Z") });
  assert.deepEqual(r, { checked: 3, parked: 0, requeued: 0, failed: 0 });
  assert.equal(f.updates.length, 0);
});

test("a failed/completed queue entry doesn't count as live", async () => {
  const f = stuckFixture([{ id: "j4", status: "PROCESSING", phase: null, idempotencyKey: "pt_4", scheduledAt: null, updatedAt: at }], { pt_4: "failed" });
  const r = await recoverStuckJobs(f.prisma as any, f.queue as any, { stuckMs: 1800_000, now: new Date("2026-12-17T11:00:00Z") });
  assert.equal(r.requeued, 1);
});

function importFixture(rows: any[], live: Record<string, string> = {}) {
  const updates: any[] = [];
  const added: any[] = [];
  const prisma = {
    mediaAsset: {
      findMany: async (args: any) => {
        assert.equal(args.where.status, "PROCESSING");
        assert.deepEqual(args.where.sourceUrl, { not: null }, "only link imports, never browser uploads");
        return rows;
      },
      updateMany: async (args: any) => { updates.push(args); return { count: 1 }; },
    },
  };
  const queue = {
    getJob: async (id: string) => (live[id] ? { getState: async () => live[id] } : undefined),
    add: async (name: string, data: any, opts: any) => { added.push({ name, data, opts }); return {}; },
  };
  return { prisma, queue, updates, added };
}

test("stranded import (no live queue entry) is re-queued with a new job id; bookkeeping kept", async () => {
  const f = importFixture([{ id: "a1", metadata: { jobId: "import_old", retries: 1 }, updatedAt: at }], { import_old: "failed" });
  const r = await recoverStuckImports(f.prisma as any, f.queue as any, { stuckMs: 900_000, now: new Date("2026-12-17T11:00:00Z") });
  assert.deepEqual(r, { checked: 1, requeued: 1, failed: 0, errors: 0 });
  assert.equal(f.added[0].name, "import");
  assert.notEqual(f.added[0].opts.jobId, "import_old");
  assert.equal(f.updates[0].data.metadata.recoveries, 1);
  assert.equal(f.updates[0].data.metadata.retries, 1);
  assert.deepEqual(f.updates[0].where, { id: "a1", status: "PROCESSING", updatedAt: at });
});

test("import with a waiting/delayed/active job is left alone", async () => {
  const f = importFixture([{ id: "a2", metadata: { jobId: "import_j" }, updatedAt: at }], { import_j: "delayed" });
  const r = await recoverStuckImports(f.prisma as any, f.queue as any, { stuckMs: 900_000, now: new Date("2026-12-17T11:00:00Z") });
  assert.equal(r.requeued + r.failed, 0);
});

test("an import that keeps getting stranded is failed with a reason instead of looping", async () => {
  const f = importFixture([{ id: "a3", metadata: { jobId: "import_j", recoveries: 3 }, updatedAt: at }]);
  const r = await recoverStuckImports(f.prisma as any, f.queue as any, { stuckMs: 900_000, now: new Date("2026-12-17T11:00:00Z") });
  assert.equal(r.failed, 1);
  assert.equal(f.updates[0].data.status, "FAILED");
  assert.equal(f.added.length, 0);
});
