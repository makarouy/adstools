/**
 * Smart URL import (MediaService): preview, batch, duplicates, quotas, retry,
 * per-link status. Prisma is an in-memory double; oEmbed is a mocked fetch.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MediaService, importStatus } from "../src/media/media.service";

type Row = any;
function setup(rows: Row[] = [], opts: { enqueueFails?: boolean } = {}) {
  const queued: { id: string; jobId: string }[] = [];
  const prisma: any = {
    mediaAsset: {
      findFirst: async ({ where }: any) => rows
        .filter((r) => r.workspaceId === where.workspaceId)
        .filter((r) => !where.id || r.id === where.id)
        .filter((r) => !where.sourceUrl?.in || where.sourceUrl.in.includes(r.sourceUrl))
        .filter((r) => !where.status?.in || where.status.in.includes(r.status))[0] ?? null,
      findMany: async ({ where }: any) => rows.filter((r) => r.workspaceId === where.workspaceId && where.id.in.includes(r.id)),
      count: async ({ where }: any) => rows.filter((r) => r.workspaceId === where.workspaceId && (!where.status || r.status === where.status)).length,
      create: async ({ data }: any) => { const r = { id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`, createdAt: new Date(), objectKey: null, importError: null, ...data }; rows.push(r); return r; },
      update: async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data),
      updateMany: async ({ where, data }: any) => {
        const r = rows.find((x) => x.id === where.id && x.status === where.status);
        if (!r) return { count: 0 };
        Object.assign(r, data);
        return { count: 1 };
      },
    },
  };
  const workspaces: any = { requireMember: async () => ({ role: "EDITOR" }) };
  const queue: any = { enqueueImport: async (d: any, jobId: string) => { if (opts.enqueueFails) throw new Error("down"); queued.push({ id: d.mediaAssetId, jobId }); } };
  const settings: any = { get: async () => "" };
  return { svc: new MediaService(prisma, workspaces, queue, settings), rows, queued };
}

test("preview detects every supported source and fetches YouTube oEmbed metadata; no request to user hosts", async () => {
  const fetched: string[] = [];
  (globalThis as any).fetch = async (u: string) => {
    fetched.push(String(u));
    return { ok: true, text: async () => JSON.stringify({ title: "Never Gonna", author_name: "Rick", thumbnail_url: "https://i.ytimg.com/vi/x/hq.jpg" }) };
  };
  const { svc } = setup();
  const r = await svc.previewImports("ws", "u", [
    "https://youtu.be/dQw4w9WgXcQ?si=1", "https://cdn.example.com/a/clip.MOV", "https://x.example.com/p.png",
    "https://drive.google.com/file/d/ABC123/view", "https://www.capcut.com/t/xyz", "http://localhost/admin", "not a link",
  ]);
  const by = (i: number) => r.items[i] as any;
  assert.equal(by(0).platform, "youtube");
  assert.equal(by(0).normalizedUrl, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(by(0).title, "Never Gonna");
  assert.equal(by(0).access, "original_file");
  assert.deepEqual([by(1).kind, by(1).mediaType, by(1).title], ["direct", "video", "clip.MOV"]);
  assert.equal(by(2).mediaType, "image");
  assert.equal(by(3).cloud, "google_drive");
  assert.equal(by(4).platform, "capcut");
  assert.equal(by(5).valid, false);
  assert.equal(by(6).valid, false);
  assert.ok(fetched.every((u) => u.startsWith("https://www.youtube.com/oembed")), fetched.join(" "));
});

test("the same link twice (any form) reuses the first import instead of downloading again", async () => {
  const { svc, queued } = setup();
  const a = await svc.createImport("ws", "u", "https://youtu.be/dQw4w9WgXcQ");
  const b = await svc.createImport("ws", "u", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share");
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
  assert.equal(b.mediaAssetId, a.mediaAssetId);
  assert.equal(queued.length, 1);
});

test("batch import: one bad link doesn't stop the others; at most 20 links", async () => {
  const { svc } = setup();
  const r = await svc.createImports("ws", "u", ["https://x.com/a.mp4", "http://127.0.0.1/x.mp4", "https://x.com/b.jpg"]);
  assert.deepEqual(r.items.map((i: any) => i.ok), [true, false, true]);
  await assert.rejects(svc.createImports("ws", "u", Array.from({ length: 21 }, (_, i) => `https://x.com/${i}.mp4`)), /At most 20/);
});

test("quota: too many running imports → 429", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, workspaceId: "ws", status: "PROCESSING", sourceUrl: `https://x.com/${i}.mp4` }));
  const { svc } = setup(rows);
  await assert.rejects(svc.createImport("ws", "u", "https://x.com/new.mp4"), (e: any) => e.getStatus?.() === 429);
});

test("retry: failed imports get a fresh job id, up to 5 times; unsupported platforms can't be retried", async () => {
  const id = "00000000-0000-4000-8000-0000000000aa";
  const rows: Row[] = [{ id, workspaceId: "ws", status: "FAILED", sourceUrl: "https://x.com/a.mp4", metadata: { retries: 0, jobId: "import_old" }, sizeBytes: 0n, objectKey: null }];
  const { svc, queued } = setup(rows);
  const v = await svc.retryImport("ws", "u", id);
  assert.equal(v.importStatus, "checking_access");
  assert.notEqual(queued[0]!.jobId, "import_old");
  rows[0].status = "FAILED"; rows[0].metadata.retries = 5;
  await assert.rejects(svc.retryImport("ws", "u", id), /Already retried 5 times/);
  rows[0].status = "UNSUPPORTED_SOURCE"; rows[0].metadata = { needs: "original_file" };
  await assert.rejects(svc.retryImport("ws", "u", id), /Upload the original file/);
  rows[0].metadata = { needs: "permission", retries: 0 };
  assert.equal((await svc.retryImport("ws", "u", id)).importStatus, "checking_access", "permission case retries after connecting the account");
});

test("per-link status mapping", () => {
  assert.equal(importStatus("PROCESSING", { stage: "downloading" }), "importing");
  assert.equal(importStatus("PROCESSING", { stage: "resolving" }), "checking_access");
  assert.equal(importStatus("PROCESSING", { stage: "thumbnail" }), "processing");
  assert.equal(importStatus("UNSUPPORTED_SOURCE", { needs: "unavailable" }), "unavailable");
  assert.equal(importStatus("PROCESSING", { stage: "uploading" }), "processing");
  assert.equal(importStatus("READY", {}), "completed");
  assert.equal(importStatus("UNSUPPORTED_SOURCE", { needs: "permission" }), "permission_required");
  assert.equal(importStatus("UNSUPPORTED_SOURCE", {}), "original_required");
  assert.equal(importStatus("FAILED", {}), "failed");
});

test("batch status only returns this workspace's imports", async () => {
  const mine = "00000000-0000-4000-8000-000000000001";
  const theirs = "00000000-0000-4000-8000-000000000002";
  const { svc } = setup([
    { id: mine, workspaceId: "ws", status: "READY", objectKey: null, sizeBytes: 10n, metadata: {} },
    { id: theirs, workspaceId: "other", status: "READY", objectKey: null, sizeBytes: 10n, metadata: {} },
  ]);
  const r = await svc.getImports("ws", "u", [mine, theirs, "not-a-uuid"]);
  assert.deepEqual(r.items.map((i: any) => i.id), [mine]);
});

test("workspace isolation: another workspace's import can't be retried or reused as a duplicate", async () => {
  const theirs = "00000000-0000-4000-8000-0000000000bb";
  const { svc, queued } = setup([{ id: theirs, workspaceId: "other", status: "FAILED", sourceUrl: "https://x.com/shared.mp4", metadata: { retries: 0 }, sizeBytes: 0n, objectKey: null }]);
  await assert.rejects(svc.retryImport("ws", "u", theirs), /not found/i);
  const r = await svc.createImport("ws", "u", "https://x.com/shared.mp4");
  assert.equal(r.duplicate, false, "the same link in another workspace is a new import here");
  assert.notEqual(r.mediaAssetId, theirs);
  assert.equal(queued.length, 1);
});
