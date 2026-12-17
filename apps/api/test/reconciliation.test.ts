/**
 * ReconciliationService tests. Prisma is an in-memory double; the Graph API is
 * mocked; @prisma/client is stubbed via tsconfig paths. Covers accurate
 * recovered timestamps (publishedAt null + reconciledAt), idempotent/
 * concurrency-safe recovery, workspace isolation, and that recovery never
 * publishes or fabricates ids/timestamps.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { ReconciliationService } from "../src/reconciliation/reconciliation.service";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
const CIPHER = encryptSecret("PAGE_TOKEN");

function makeFake(seed: { status?: string; containerId?: string | null; workspaceId?: string; resultExists?: boolean; admitAllClaims?: boolean } = {}) {
  const wsId = seed.workspaceId ?? "ws";
  const job: any = {
    id: "job1", status: seed.status ?? "NEEDS_RECONCILIATION", phase: seed.status === "SUCCEEDED" ? "recovered" : "ambiguous",
    providerContainerId: seed.containerId === undefined ? "cX" : seed.containerId, attempts: 1, lastError: "ambiguous", createdAt: new Date(),
    result: seed.resultExists ? { providerPostId: null, publishedAt: null, responseMetadata: { recovered: true, reconciledAt: "2024-01-01T00:00:00Z" } } : null,
    postTarget: {
      id: "t1", postId: "post1",
      post: { id: "post1", caption: "hi", status: "PROCESSING", workspaceId: wsId },
      socialProfile: { id: "prof1", name: "My IG", providerProfileId: "IGUSER", metadata: { tokenCiphertext: CIPHER }, socialAccount: { provider: "INSTAGRAM" } },
    },
  };
  const results: any[] = [];
  const target = { id: "t1", postId: "post1", status: "PROCESSING" };
  const matchesWs = (where: any) => {
    const w = where?.postTarget?.post?.workspaceId;
    return !w || w === wsId;
  };
  const createResult = (data: any) => {
    if (job.result) { const e: any = new Error("unique"); e.code = "P2002"; throw e; }
    job.result = data; results.push(data); return data;
  };
  const tx = {
    publishJob: {
      updateMany: async ({ where, data }: any) => {
        if (seed.admitAllClaims) { Object.assign(job, data); return { count: 1 }; }
        if (where.status && job.status !== where.status) return { count: 0 };
        Object.assign(job, data); return { count: 1 };
      },
    },
    publishingResult: { create: async ({ data }: any) => createResult(data) },
    postTarget: { update: async ({ data }: any) => { Object.assign(target, data); return target; } },
  };
  const prisma: any = {
    publishJob: {
      findFirst: async ({ where }: any) => (where.id === job.id && matchesWs(where) ? job : null),
      findMany: async () => (job.status === "NEEDS_RECONCILIATION" ? [job] : []),
      update: async ({ data }: any) => { Object.assign(job, data); return job; },
    },
    publishingResult: { create: async ({ data }: any) => createResult(data) },
    postTarget: { update: async ({ data }: any) => { Object.assign(target, data); return target; }, findMany: async () => [target] },
    post: { update: async () => ({}) },
    $transaction: async (arg: any) => (typeof arg === "function" ? arg(tx) : Promise.all(arg)),
  };
  const workspaces: any = { requireMember: async () => ({ role: "ADMIN" }) };
  return { prisma, job, results, target, svc: new ReconciliationService(prisma, workspaces) };
}

function mockStatus(code: string) {
  (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => ({ status_code: code }) } as unknown as Response);
}

test("recovered publish has publishedAt = null and a separate reconciledAt", async () => {
  const f = makeFake();
  mockStatus("PUBLISHED");
  const r = await f.svc.recheck("ws", "admin1", "job1");
  assert.equal(r.reconciled, true);
  assert.equal(f.results[0].publishedAt, null, "no fabricated publication time");
  assert.equal(f.results[0].providerPostId, null, "no fabricated media id");
  assert.equal(f.results[0].responseMetadata.recovered, true);
  assert.ok(f.results[0].responseMetadata.reconciledAt, "reconciledAt recorded separately");
  assert.equal(f.results[0].responseMetadata.recoveredContainerId, "cX");
});

test("still-FINISHED recheck keeps the job parked and writes no result", async () => {
  const f = makeFake();
  mockStatus("FINISHED");
  const r = await f.svc.recheck("ws", "admin1", "job1");
  assert.equal(r.reconciled, false);
  assert.equal(r.status, "NEEDS_RECONCILIATION");
  assert.equal(f.results.length, 0);
});

test("repeated recheck after recovery returns a stable result (no 500, no second result)", async () => {
  const f = makeFake();
  mockStatus("PUBLISHED");
  await f.svc.recheck("ws", "admin1", "job1");
  const again = await f.svc.recheck("ws", "admin1", "job1");
  assert.equal(again.reconciled, true);
  assert.equal(again.alreadyRecovered, true);
  assert.equal(f.results.length, 1, "exactly one publishing result");
});

test("already-recovered job (seeded SUCCEEDED) returns stable alreadyRecovered", async () => {
  const f = makeFake({ status: "SUCCEEDED", resultExists: true });
  mockStatus("PUBLISHED");
  const r = await f.svc.recheck("ws", "admin1", "job1");
  assert.equal(r.alreadyRecovered, true);
  assert.equal(f.results.length, 0, "no new result created");
});

test("concurrent rechecks: exactly one wins, the other is alreadyRecovered", async () => {
  const f = makeFake();
  mockStatus("PUBLISHED");
  const [a, b] = await Promise.all([f.svc.recheckAny("job1", "u1"), f.svc.recheckAny("job1", "u2")]);
  const wins = [a, b].filter((r) => r.reconciled && !r.alreadyRecovered).length;
  const stable = [a, b].filter((r) => r.alreadyRecovered).length;
  assert.equal(wins, 1);
  assert.equal(stable, 1);
  assert.equal(f.results.length, 1, "only one publishing result despite the race");
});

test("unique-constraint conflict on the result is handled gracefully (lost race)", async () => {
  // admitAllClaims lets both transitions pass the conditional; the result's
  // unique constraint (P2002) is what prevents a duplicate.
  const f = makeFake({ admitAllClaims: true });
  mockStatus("PUBLISHED");
  await f.svc.recheck("ws", "admin1", "job1"); // creates the result
  const again = await f.svc.recheckAny("job1", "u2"); // create throws P2002 → caught
  assert.equal(again.alreadyRecovered, true);
  assert.equal(f.results.length, 1);
});

test("workspace isolation: a job in another workspace is not found", async () => {
  const f = makeFake({ workspaceId: "ws" });
  mockStatus("PUBLISHED");
  await assert.rejects(() => f.svc.recheck("other-ws", "admin1", "job1"), /not found/i);
});

test("unauthorized: a non-admin is rejected before any provider call", async () => {
  const f = makeFake();
  (f.svc as any).workspaces = { requireMember: async () => { throw new Error("Insufficient workspace role"); } };
  mockStatus("PUBLISHED");
  await assert.rejects(() => f.svc.recheck("ws", "viewer", "job1"), /Insufficient workspace role/);
  assert.equal(f.results.length, 0);
});

test("platform-admin listAll + getAny project no token material", async () => {
  const f = makeFake();
  const list = await f.svc.listAll();
  assert.equal(list.length, 1);
  assert.equal(JSON.stringify(list).includes("tokenCiphertext"), false);
  assert.equal(JSON.stringify(list).includes("PAGE_TOKEN"), false);
  const one = await f.svc.getAny("job1");
  assert.equal(one.provider, "INSTAGRAM");
  assert.equal(one.publishedAt, null);
});

test("recheck of a Facebook post / YouTube / TikTok job queues the worker's status check and never publishes", async () => {
  for (const phase of ["fb_post_started", "yt_upload_started", "tt_publish_started"]) {
    const queued: string[] = [];
    const job: any = {
      id: `job-${phase}`, status: "NEEDS_RECONCILIATION", phase, providerContainerId: null,
      postTarget: { id: "t", postId: "p", post: { workspaceId: "ws" }, socialProfile: { socialAccount: { provider: "FACEBOOK" }, metadata: {} } },
    };
    const prisma: any = { publishJob: { findFirst: async () => job } };
    const workspaces: any = { requireMember: async () => undefined };
    const svc = new ReconciliationService(prisma, workspaces, { enqueueReconcile: async (id: string) => { queued.push(id); } } as any);
    const r = await svc.recheckAny(job.id, "admin");
    assert.equal(r.providerStatus, "CHECK_QUEUED");
    assert.equal(r.status, "NEEDS_RECONCILIATION");
    assert.deepEqual(queued, [job.id]);
  }
});
