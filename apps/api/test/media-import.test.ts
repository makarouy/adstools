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
  assert.equal(by(0).access, "extractor", "YouTube is read by the worker's media extractor");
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
  const a = await svc.createImport("ws", "u", "https://youtu.be/dQw4w9WgXcQ", undefined, true);
  const b = await svc.createImport("ws", "u", "https://www.youtube.com/watch?v=dQw4w9WgXcQ&feature=share", undefined, true);
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
  assert.equal(b.mediaAssetId, a.mediaAssetId);
  assert.equal(queued.length, 1);
});

test("batch import: one bad link doesn't stop the others; at most 20 links", async () => {
  const { svc } = setup();
  const r = await svc.createImports("ws", "u", ["https://media.example.com/a.mp4", "http://127.0.0.1/x.mp4", "https://media.example.com/b.jpg"]);
  assert.deepEqual(r.items.map((i: any) => i.ok), [true, false, true]);
  await assert.rejects(svc.createImports("ws", "u", Array.from({ length: 21 }, (_, i) => `https://media.example.com/${i}.mp4`)), /At most 20/);
});

test("quota: too many running imports → 429", async () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, workspaceId: "ws", status: "PROCESSING", sourceUrl: `https://media.example.com/${i}.mp4` }));
  const { svc } = setup(rows);
  await assert.rejects(svc.createImport("ws", "u", "https://media.example.com/new.mp4"), (e: any) => e.getStatus?.() === 429);
});

test("retry: failed imports get a fresh job id, up to 5 times; unsupported platforms can't be retried", async () => {
  const id = "00000000-0000-4000-8000-0000000000aa";
  const rows: Row[] = [{ id, workspaceId: "ws", status: "FAILED", sourceUrl: "https://media.example.com/a.mp4", metadata: { retries: 0, jobId: "import_old" }, sizeBytes: 0n, objectKey: null }];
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
  assert.equal(importStatus("PROCESSING", { stage: "downloading" }), "downloading");
  assert.equal(importStatus("PROCESSING", { stage: "resolving" }), "checking_access");
  assert.equal(importStatus("PROCESSING", { stage: "thumbnail" }), "processing");
  assert.equal(importStatus("UNSUPPORTED_SOURCE", { needs: "unavailable" }), "unavailable");
  assert.equal(importStatus("PROCESSING", { stage: "uploading" }), "uploading");
  assert.equal(importStatus("PROCESSING", { stage: "merging" }), "processing");
  assert.equal(importStatus("UNSUPPORTED_SOURCE", { needs: "connected_account" }), "connected_account_required");
  assert.equal(importStatus("UNSUPPORTED_SOURCE", { needs: "public_content_access" }), "public_content_access_required");
  assert.equal(importStatus("FAILED", { canceled: true }), "canceled");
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
  const { svc, queued } = setup([{ id: theirs, workspaceId: "other", status: "FAILED", sourceUrl: "https://media.example.com/shared.mp4", metadata: { retries: 0 }, sizeBytes: 0n, objectKey: null }]);
  await assert.rejects(svc.retryImport("ws", "u", theirs), /not found/i);
  const r = await svc.createImport("ws", "u", "https://media.example.com/shared.mp4");
  assert.equal(r.duplicate, false, "the same link in another workspace is a new import here");
  assert.notEqual(r.mediaAssetId, theirs);
  assert.equal(queued.length, 1);
});


test("cancel: a running import is marked canceled (retryable) and its waiting queue entry removed; finished ones can't be canceled", async () => {
  const id = "00000000-0000-4000-8000-0000000000cc";
  const rows: Row[] = [{ id, workspaceId: "ws", status: "PROCESSING", sourceUrl: "https://media.example.com/a.mp4", metadata: { jobId: "import_j1", stage: "downloading" }, sizeBytes: 0n, objectKey: null }];
  const removed: string[] = [];
  const { svc } = setup(rows);
  (svc as any).queue.removeImportIfWaiting = async (j: string) => { removed.push(j); return true; };
  const v = await svc.cancelImport("ws", "u", id);
  assert.equal(v.importStatus, "canceled");
  assert.equal(v.canRetry, true);
  assert.deepEqual(removed, ["import_j1"]);
  await assert.rejects(svc.cancelImport("ws", "u", id), /only running imports/);
  await assert.rejects(svc.cancelImport("other-ws", "u", id), /not found/i);
});

test("chosen format is stored for the worker; invalid format ids are ignored", async () => {
  const { svc, rows } = setup();
  await svc.createImport("ws", "u", "https://media.example.com/one.mp4", "mp4-632000");
  await svc.createImport("ws", "u", "https://media.example.com/two.mp4", "../../etc/passwd");
  assert.equal(rows[0].metadata.formatId, "mp4-632000");
  assert.equal(rows[1].metadata.formatId, undefined);
});

test("preview: X with a token lists formats without exposing CDN URLs; provider detection for valid/invalid/unsupported", async () => {
  (globalThis as any).fetch = async (u: string) => {
    assert.match(String(u), /^https:\/\/api\.x\.com\/2\/tweets\//);
    return { ok: true, text: async () => JSON.stringify({ data: { text: "Clip" }, includes: { media: [{ type: "video", duration_ms: 4000, variants: [
      { content_type: "video/mp4", bit_rate: 950000, url: "https://video.twimg.com/a/vid/640x360/m.mp4" }] }] } }) };
  };
  const { svc } = setup();
  (svc as any).settings = { get: async (k: string) => (k === "X_BEARER_TOKEN" ? "BT" : "") };
  const r = await svc.previewImports("ws", "u", ["https://x.com/a/status/1790000000000000001", "https://www.pinterest.com/pin/1/", "ftp://nope", "https://instagram.com/reel/AbCdEf12345/"]);
  const [x, pin, bad, ig] = r.items as any[];
  assert.deepEqual([x.source, x.access, x.defaultFormatId], ["x", "platform_api", "mp4-950000"]);
  assert.equal(x.formats[0].label, "360p (SD)");
  assert.ok(!JSON.stringify(x.formats).includes("twimg"), "no CDN URL in the response");
  assert.deepEqual([pin.source, pin.access], ["pinterest", "original_file"]);
  assert.equal(bad.valid, false);
  assert.deepEqual([ig.source, ig.access], ["instagram", "connected_account"]);
});

test("path traversal: a hostile URL file name is stored as a flat display name; the storage key is server-made", async () => {
  const { svc, rows } = setup();
  await svc.createImport("ws", "u", "https://media.example.com/x/%2e%2e%2f%2e%2e%2fetc%2fpasswd.mp4");
  const r = rows[0];
  assert.ok(!r.fileName.includes("/") && !r.fileName.includes("\\"), `fileName ${r.fileName}`);
  assert.equal(r.objectKey ?? null, null, "nothing is stored until the worker writes under workspaces/<ws>/imports/<id>");
});

test("YouTube/Facebook: preview offers the two extractor presets; importing needs the rights confirmation, which is recorded", async () => {
  (globalThis as any).fetch = async () => { throw new Error("offline"); }; // oEmbed unreachable: metadata unknown, not "removed"
  const { svc, rows } = setup();
  const r = await svc.previewImports("ws", "u", ["https://youtu.be/dQw4w9WgXcQ?si=x", "https://www.facebook.com/watch/?v=1234567890123"]);
  for (const it of r.items as any[]) {
    assert.equal(it.access, "extractor", JSON.stringify(it));
    assert.deepEqual(it.formats.map((f: any) => f.id), ["mp4-1080", "best"]);
    assert.equal(it.defaultFormatId, "mp4-1080");
    assert.equal(it.requiresRightsConfirmation, true);
  }
  await assert.rejects(svc.createImport("ws", "u", "https://youtu.be/dQw4w9WgXcQ"), /own this video or have the owner's permission/);
  assert.equal(rows.length, 0, "nothing queued without confirmation");
  const batch = await svc.createImports("ws", "u", ["https://youtu.be/dQw4w9WgXcQ"], {});
  assert.equal(batch.items[0]!.ok, false);
  await svc.createImport("ws", "u", "https://youtu.be/dQw4w9WgXcQ", "best", true);
  assert.equal(rows[0].metadata.rightsConfirmedBy, "u");
  assert.equal(rows[0].metadata.formatId, "best");
  // Other sources don't ask for it.
  await svc.createImport("ws", "u", "https://media.example.com/clip.mp4");
  assert.equal(rows[1].metadata.rightsConfirmedBy, undefined);
});
