/**
 * Posts management (PublishingService: list view, edit, retry).
 * MOCKED: Prisma is an in-memory double and the queue a recorder. Proves the
 * safety rules, not live Facebook behaviour: retry never re-sends a Page whose
 * publish may already have reached Facebook, and edits stop once a post was handed over.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublishingService } from "../src/publishing/publishing.service";

type Target = { id: string; status: string; providerOptions: any; socialProfileId: string; job: any };

function world(post: { status: string; targets: Target[] }) {
  const p = {
    id: "post1", workspaceId: "ws1", caption: "Hello", status: post.status, createdAt: new Date("2026-12-01T00:00:00Z"), updatedAt: new Date(),
    media: [{ id: "m1" }],
    targets: post.targets.map((t) => ({ ...t, socialProfile: { name: `Page ${t.id}`, socialAccount: { provider: "FACEBOOK" } } })),
  };
  const enqueued: { id: string; key: string }[] = [];
  const audit: any[] = [];
  const prisma: any = {
    post: {
      findFirst: async ({ where }: any) => (where.id === p.id && where.workspaceId === "ws1" ? p : null),
      findMany: async () => [p],
      update: async ({ data }: any) => Object.assign(p, data),
    },
    postTarget: { update: async ({ where, data }: any) => Object.assign(p.targets.find((t) => t.id === where.id)!, data) },
    publishJob: {
      updateMany: async ({ where, data }: any) => {
        const t = p.targets.find((x) => x.job?.id === where.id && x.job.status === where.status);
        if (!t) return { count: 0 };
        Object.assign(t.job, data);
        return { count: 1 };
      },
    },
    auditLog: { create: async ({ data }: any) => { audit.push(data); return data; } },
  };
  prisma.$transaction = async (fn: any) => fn(prisma);
  const workspaces: any = { requireMember: async () => ({ role: "OWNER" }) };
  const queue: any = { enqueuePublish: async (d: any, o: any) => { enqueued.push({ id: d.publishJobId, key: o.idempotencyKey }); } };
  return { p, enqueued, audit, svc: new PublishingService(prisma, workspaces, {} as any, queue) };
}

const job = (id: string, status: string, phase: string | null = null, providerPostId: string | null = null) =>
  ({ id, status, phase, attempts: 3, lastError: "boom", idempotencyKey: `pt_${id}_old`, result: providerPostId ? { providerPostId, publishedAt: new Date(), responseMetadata: { permalink: `https://www.facebook.com/${providerPostId}` } } : null });

test("list view: each Page has its own result, post ID and link; retry flags are per Page", async () => {
  const { svc } = world({ status: "PARTIALLY_PUBLISHED", targets: [
    { id: "a", status: "PUBLISHED", providerOptions: { kind: "video" }, socialProfileId: "pa", job: job("ja", "SUCCEEDED", "confirmed", "111_222") },
    { id: "b", status: "FAILED", providerOptions: { kind: "video" }, socialProfileId: "pb", job: job("jb", "FAILED") },
  ] });
  const [v] = await svc.listPosts("ws1", "u1", { status: "partially_published,bogus" });
  assert.equal(v!.kind, "video");
  assert.equal(v!.targets[0]!.providerPostId, "111_222");
  assert.equal(v!.targets[0]!.permalink, "https://www.facebook.com/111_222");
  assert.equal(v!.targets[0]!.canRetry, false);
  assert.equal(v!.targets[1]!.canRetry, true);
  assert.equal(v!.canRetry, true);
  assert.equal(v!.canEdit, false, "a partly published post can't be edited");
});

test("retry re-sends only the cleanly failed Page, with a new idempotency key", async () => {
  const w = world({ status: "PARTIALLY_PUBLISHED", targets: [
    { id: "a", status: "PUBLISHED", providerOptions: { kind: "video" }, socialProfileId: "pa", job: job("ja", "SUCCEEDED", "confirmed", "111_222") },
    { id: "b", status: "FAILED", providerOptions: { kind: "video", scheduledAt: 1 }, socialProfileId: "pb", job: job("jb", "FAILED", "container_building") },
    { id: "c", status: "FAILED", providerOptions: { kind: "video" }, socialProfileId: "pc", job: job("jc", "FAILED", "fb_upload_started") },
  ] });
  const r = await w.svc.retryFailed("ws1", "u1", "post1");
  assert.equal(r.retried, 1);
  assert.deepEqual(w.enqueued.map((e) => e.id), ["jb"]);
  assert.notEqual(w.enqueued[0]!.key, "pt_jb_old");
  const b = w.p.targets.find((t) => t.id === "b")!;
  assert.equal(b.status, "PENDING");
  assert.equal(b.job.status, "QUEUED");
  assert.equal(b.job.lastError, null);
  assert.equal(b.providerOptions.scheduledAt, null, "a past schedule time publishes now instead");
  assert.equal(w.p.targets.find((t) => t.id === "c")!.job.status, "FAILED", "upload may have reached Facebook: not re-sent");
  assert.equal(w.p.targets.find((t) => t.id === "a")!.job.status, "SUCCEEDED");
  assert.equal(w.p.status, "PROCESSING");
  assert.equal(w.audit.at(-1).action, "post.retry");
});

test("retry refuses when the only failure may already be on Facebook", async () => {
  const w = world({ status: "FAILED", targets: [
    { id: "a", status: "FAILED", providerOptions: {}, socialProfileId: "pa", job: job("ja", "NEEDS_RECONCILIATION", "ambiguous") },
  ] });
  await assert.rejects(w.svc.retryFailed("ws1", "u1", "post1"), /Facebook may already have this post/);
  assert.equal(w.enqueued.length, 0);
});

test("edit: drafts and not-yet-sent scheduled posts only", async () => {
  const draft = world({ status: "DRAFT", targets: [{ id: "a", status: "DRAFT", providerOptions: { kind: "text", link: "https://old.example" }, socialProfileId: "pa", job: null }] });
  const v = await draft.svc.updatePost("ws1", "u1", "post1", { caption: "New text", link: "https://new.example" });
  assert.equal(v.caption, "New text");
  assert.equal(v.link, "https://new.example");

  const held = world({ status: "SCHEDULED", targets: [{ id: "a", status: "SCHEDULED", providerOptions: { kind: "text", scheduledAt: 2e9 }, socialProfileId: "pa", job: job("ja", "SUCCEEDED", "confirmed", "1_2") }] });
  await assert.rejects(held.svc.updatePost("ws1", "u1", "post1", { caption: "x" }), /already handed to Facebook/);

  const queued = world({ status: "SCHEDULED", targets: [{ id: "a", status: "SCHEDULED", providerOptions: { kind: "text", scheduledAt: 2e9 }, socialProfileId: "pa", job: job("ja", "QUEUED") }] });
  const q = await queued.svc.updatePost("ws1", "u1", "post1", { caption: "Later text", firstComment: "ignored for scheduled" });
  assert.equal(q.caption, "Later text");
  assert.equal(q.firstComment, null, "first comments only run for publish-now posts");

  const published = world({ status: "PUBLISHED", targets: [{ id: "a", status: "PUBLISHED", providerOptions: {}, socialProfileId: "pa", job: job("ja", "SUCCEEDED", "confirmed", "1_2") }] });
  await assert.rejects(published.svc.updatePost("ws1", "u1", "post1", { caption: "x" }), /Duplicate it/);
});
