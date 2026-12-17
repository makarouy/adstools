/**
 * Integration tests against the REAL PublishingService.createPost() and
 * publishDraft(). Dependencies (Prisma, workspaces, entitlements, queue) are
 * in-memory doubles — no database or Redis is contacted. @prisma/client is
 * stubbed to a bare base class via tsconfig paths (the generated client cannot
 * be produced in this sandbox).
 *
 * Verifies the provider-aware scheduling contract:
 *  - Facebook jobs enqueue immediately (delay 0) and carry the native
 *    scheduled_publish_time (providerOptions.scheduledAt) so Meta holds them.
 *  - Instagram jobs get a BullMQ delay until the scheduled time.
 *  - A scheduled Instagram target is SCHEDULED at creation (the worker marks it
 *    PUBLISHED only after a confirmed publish — see the worker test suite).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublishingService } from "../src/publishing/publishing.service";

const NOW = () => Math.floor(Date.now() / 1000);

/** Build the service with fakes; returns the service + captured side effects. */
function makeService(provider: "FACEBOOK" | "INSTAGRAM") {
  const enqueued: { publishJobId: string; delayMs?: number }[] = [];
  const createdJobs: any[] = [];
  const createdTargets: any[] = [];
  let postStatus = "";
  let targetStatus = "";

  const profile = { id: "prof1", socialAccount: { provider, workspaceId: "ws1" } };

  const tx = {
    post: {
      create: async ({ data }: any) => {
        postStatus = data.status;
        const targets = (data.targets?.create ?? []).map((t: any, i: number) => {
          createdTargets.push({ id: `t${i}`, ...t });
          return { id: `t${i}`, socialProfileId: t.socialProfileId, status: t.status };
        });
        return { id: "post1", status: data.status, targets };
      },
      update: async ({ data }: any) => { postStatus = data.status; return { id: "post1", status: data.status }; },
    },
    postTarget: { update: async ({ data }: any) => { targetStatus = data.status; return data; } },
    publishJob: {
      create: async ({ data }: any) => { createdJobs.push(data); return data; },
    },
  };

  const prisma: any = {
    socialProfile: {
      findMany: async () => [profile],
    },
    mediaAsset: { findMany: async () => [{ id: "asset1", mimeType: "image/jpeg" }] },
    post: {
      findFirst: async () => ({
        id: "post1", workspaceId: "ws1", status: "DRAFT",
        targets: [{ id: "t0", socialProfileId: "prof1", socialProfile: { socialAccount: { provider } } }],
      }),
    },
    publishJob: {
      findMany: async () => createdJobs.map((j, i) => ({ ...j, id: `job${i}` })),
    },
    $transaction: async (arg: any) => (typeof arg === "function" ? arg(tx) : Promise.all(arg)),
  };

  const workspaces: any = { requireMember: async () => ({ role: "OWNER" }) };
  const entitlements: any = { assertWithinMonthlyLimit: async () => {}, recordUsage: async () => {} };
  const queue: any = {
    enqueuePublish: async (data: any, opts: any) => { enqueued.push({ publishJobId: data.publishJobId, delayMs: opts.delayMs }); },
  };

  const svc = new PublishingService(prisma, workspaces, entitlements, queue);
  return { svc, enqueued, createdJobs, createdTargets, get: () => ({ postStatus, targetStatus }) };
}

/* ---------- createPost() ---------- */
test("createPost: Facebook immediate → enqueued now, no delay, status PENDING", async () => {
  const h = makeService("FACEBOOK");
  await h.svc.createPost("ws1", "u1", { kind: "text", caption: "hi", socialProfileIds: ["prof1"] } as any);
  assert.equal(h.createdJobs.length, 1);
  assert.equal(h.createdJobs[0].scheduledAt, null, "FB job has no BullMQ delay");
  assert.equal(h.enqueued[0]!.delayMs, 0, "FB enqueued immediately");
  assert.equal(h.get().postStatus, "PENDING");
});

test("createPost: Facebook scheduled → enqueued now (delay 0) + native scheduled_publish_time, target SCHEDULED", async () => {
  const h = makeService("FACEBOOK");
  const when = NOW() + 3600;
  await h.svc.createPost("ws1", "u1", { kind: "text", caption: "hi", socialProfileIds: ["prof1"], scheduledAt: when } as any);
  assert.equal(h.createdJobs[0].scheduledAt, null, "FB uses native scheduling, not a worker delay");
  assert.equal(h.enqueued[0]!.delayMs, 0, "FB job enqueued immediately");
  // native scheduled_publish_time is carried in providerOptions for the worker → facebook.publish
  assert.equal((h.createdTargets[0].providerOptions as any).scheduledAt, when);
  assert.equal(h.get().postStatus, "SCHEDULED");
  assert.equal(h.get().targetStatus === "" ? h.createdTargets[0].status : h.get().targetStatus, "SCHEDULED");
});

test("createPost: Instagram photo post immediate → enqueued now, status PENDING", async () => {
  const h = makeService("INSTAGRAM");
  await h.svc.createPost("ws1", "u1", { kind: "photos", caption: "hi", mediaAssetIds: ["asset1"], socialProfileIds: ["prof1"] } as any);
  assert.equal(h.createdJobs[0].scheduledAt, null);
  assert.equal(h.enqueued[0]!.delayMs, 0);
  assert.equal(h.get().postStatus, "PENDING");
});

test("createPost: Instagram photo post scheduled → BullMQ delay until the time, target SCHEDULED (not PUBLISHED)", async () => {
  const h = makeService("INSTAGRAM");
  const when = NOW() + 3600;
  await h.svc.createPost("ws1", "u1", { kind: "photos", caption: "hi", mediaAssetIds: ["asset1"], socialProfileIds: ["prof1"], scheduledAt: when } as any);
  assert.notEqual(h.createdJobs[0].scheduledAt, null, "IG job is worker-delayed");
  assert.equal(new Date(h.createdJobs[0].scheduledAt).getTime(), when * 1000);
  assert.ok((h.enqueued[0]!.delayMs ?? 0) > 0, "IG enqueued with a positive delay");
  assert.equal(h.createdTargets[0].status, "SCHEDULED");
  assert.notEqual(h.createdTargets[0].status, "PUBLISHED");
});

/* ---------- publishDraft() ---------- */
test("publishDraft: Facebook scheduled → no worker delay (native), enqueued now", async () => {
  const h = makeService("FACEBOOK");
  const when = NOW() + 3600;
  await h.svc.publishDraft("ws1", "u1", "post1", when);
  assert.equal(h.createdJobs[0].scheduledAt, null);
  assert.equal(h.enqueued[0]!.delayMs, 0);
  assert.equal(h.get().postStatus, "SCHEDULED");
});

test("publishDraft: Instagram scheduled → worker delay until the time", async () => {
  const h = makeService("INSTAGRAM");
  const when = NOW() + 3600;
  await h.svc.publishDraft("ws1", "u1", "post1", when);
  assert.notEqual(h.createdJobs[0].scheduledAt, null);
  assert.equal(new Date(h.createdJobs[0].scheduledAt).getTime(), when * 1000);
  assert.ok((h.enqueued[0]!.delayMs ?? 0) > 0);
});

test("publishDraft: Instagram immediate → enqueued now, status PENDING", async () => {
  const h = makeService("INSTAGRAM");
  await h.svc.publishDraft("ws1", "u1", "post1");
  assert.equal(h.createdJobs[0].scheduledAt, null);
  assert.equal(h.enqueued[0]!.delayMs, 0);
  assert.equal(h.get().postStatus, "PENDING");
});

test("createPost: batch delay holds a publish-now post in the queue (server side), ignored when scheduled", async () => {
  const h = makeService("FACEBOOK");
  const before = Date.now();
  await h.svc.createPost("ws1", "u1", { kind: "text", caption: "hi", socialProfileIds: ["prof1"], startDelaySeconds: 30 } as any);
  const at = (h.createdJobs[0].scheduledAt as Date).getTime();
  assert.ok(at >= before + 29_000 && at <= Date.now() + 31_000, "job starts ~30 s later");
  assert.ok(h.enqueued[0]!.delayMs! > 25_000, "BullMQ delay, not a browser timer");

  const s = makeService("FACEBOOK");
  await s.svc.createPost("ws1", "u1", { kind: "text", caption: "hi", socialProfileIds: ["prof1"], scheduledAt: NOW() + 3600, startDelaySeconds: 30 } as any);
  assert.equal(s.createdJobs[0].scheduledAt, null, "Facebook's native schedule wins; no extra delay");
});
