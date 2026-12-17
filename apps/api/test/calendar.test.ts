/**
 * Tests for CalendarService against an in-memory Prisma double and a fake
 * queue. @prisma/client is stubbed via tsconfig paths. No DB/Redis is used.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CalendarService } from "../src/calendar/calendar.service";

const NOW = () => Math.floor(Date.now() / 1000);

function makeFake(posts: any[]) {
  const enqueue: any[] = [];
  const canceled: string[] = [];
  const updates: any = { post: [], target: [], job: [] };
  const byId = new Map(posts.map((p) => [p.id, p]));

  const tx = {
    post: { update: async ({ where, data }: any) => { updates.post.push({ where, data }); Object.assign(byId.get(where.id) ?? {}, data); } },
    postTarget: { update: async ({ where, data }: any) => { updates.target.push({ where, data }); } },
    publishJob: { update: async ({ where, data }: any) => { updates.job.push({ where, data }); } },
  };
  const prisma: any = {
    post: {
      findMany: async () => posts,
      findFirst: async ({ where }: any) => byId.get(where.id) ?? null,
      update: async ({ where, data }: any) => { Object.assign(byId.get(where.id) ?? {}, data); return data; },
    },
    postTarget: { update: async () => ({}) },
    publishJob: { update: async () => ({}) },
    $transaction: async (arg: any) => (typeof arg === "function" ? arg(tx) : Promise.all(arg)),
  };
  const workspaces: any = { requireMember: async () => ({ role: "EDITOR" }) };
  const queue: any = {
    reschedulePublish: async (d: any, o: any) => enqueue.push({ ...d, ...o }),
    cancelPublish: async (k: string) => canceled.push(k),
  };
  return { svc: new CalendarService(prisma, workspaces, queue), enqueue, canceled, updates };
}

function post(id: string, provider: string, scheduledAt: number | null, status = "SCHEDULED", jobStatus = "QUEUED") {
  return {
    id, caption: `cap ${id}`, status, createdAt: new Date(),
    targets: [{
      id: `t_${id}`, providerOptions: { kind: "photos", scheduledAt },
      socialProfile: { name: "P", socialAccount: { provider } },
      job: { id: `j_${id}`, idempotencyKey: `k_${id}`, status: jobStatus },
    }],
  };
}

test("getCalendar: returns in-window items, filters out-of-window, sorts by time", async () => {
  const soon = NOW() + 3600;
  const far = NOW() + 120 * 86400;
  const f = makeFake([post("a", "INSTAGRAM", soon), post("b", "FACEBOOK", far)]);
  const r = await f.svc.getCalendar("ws", "u", NOW() - 86400, NOW() + 7 * 86400);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0]!.postId, "a");
  assert.equal(r.items[0]!.scheduledFor, soon);
  assert.equal(r.items[0]!.targets[0]!.provider, "INSTAGRAM");
});

test("reschedule: Instagram → job gets worker delay + queue reschedule with positive delay", async () => {
  const when = NOW() + 7200;
  const f = makeFake([post("a", "INSTAGRAM", NOW() + 3600)]);
  const r = await f.svc.reschedule("ws", "u", "a", when);
  assert.equal(r.status, "SCHEDULED");
  assert.equal(r.scheduledAt, when);
  const jobUpd = f.updates.job[0].data;
  assert.notEqual(jobUpd.scheduledAt, null, "IG job is worker-delayed");
  assert.equal(f.enqueue.length, 1);
  assert.ok(f.enqueue[0].delayMs > 0, "IG re-enqueued with positive delay");
  assert.equal(f.enqueue[0].idempotencyKey, "k_a");
});

test("reschedule: Facebook → no worker delay (native), queue reschedule delay 0", async () => {
  const when = NOW() + 7200;
  const f = makeFake([post("b", "FACEBOOK", NOW() + 3600)]);
  await f.svc.reschedule("ws", "u", "b", when);
  assert.equal(f.updates.job[0].data.scheduledAt, null, "FB uses native scheduling");
  assert.equal(f.enqueue[0].delayMs, 0);
  // providerOptions carries the native scheduled_publish_time
  assert.equal(f.updates.target[0].data.providerOptions.scheduledAt, when);
});

test("reschedule: rejects a time under 10 minutes ahead", async () => {
  const f = makeFake([post("a", "INSTAGRAM", NOW() + 3600)]);
  await assert.rejects(() => f.svc.reschedule("ws", "u", "a", NOW() + 60), /at least 10 minutes/);
});

test("reschedule: blocked once a job has been dispatched (SUCCEEDED)", async () => {
  const f = makeFake([post("a", "INSTAGRAM", NOW() + 3600, "PROCESSING", "SUCCEEDED")]);
  await assert.rejects(() => f.svc.reschedule("ws", "u", "a", NOW() + 7200), /already been sent to a provider/);
  assert.equal(f.enqueue.length, 0);
});

test("cancel: sets CANCELED and removes the queued job", async () => {
  const f = makeFake([post("a", "INSTAGRAM", NOW() + 3600)]);
  const r = await f.svc.cancel("ws", "u", "a");
  assert.equal(r.status, "CANCELED");
  assert.deepEqual(f.canceled, ["k_a"]);
});

test("cancel: blocked for an already-published post", async () => {
  const f = makeFake([post("a", "INSTAGRAM", null, "PUBLISHED", "SUCCEEDED")]);
  await assert.rejects(() => f.svc.cancel("ws", "u", "a"), /Cannot cancel/);
  assert.equal(f.canceled.length, 0);
});
