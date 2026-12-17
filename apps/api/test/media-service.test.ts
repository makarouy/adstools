import { test } from "node:test";
import assert from "node:assert/strict";
import { MediaService } from "../src/media/media.service";

test("URL import queue failure marks the new asset FAILED and exposes the enqueue error", async () => {
  const updates: any[] = [];
  const prisma: any = {
    mediaAsset: {
      create: async () => ({ id: "asset-import-1" }),
      update: async ({ data }: any) => { updates.push(data); return { id: "asset-import-1", ...data }; },
      findFirst: async () => null, // no earlier import of this link
      count: async () => 0, // within quota
    },
  };
  const workspaces: any = { requireMember: async () => ({ role: "EDITOR" }) };
  const queue: any = { enqueueImport: async () => { throw new Error("Redis unavailable"); } };
  const service = new MediaService(prisma, workspaces, queue);

  await assert.rejects(
    () => service.createImport("workspace-1", "user-1", "https://cdn.example.com/video.mp4"),
    /Redis unavailable/,
  );
  assert.equal(updates.length, 1);
  assert.equal(updates[0].status, "FAILED");
  assert.match(updates[0].importError, /Could not start import: Redis unavailable/);
});

test("media finalize verifies S3 object size and PNG signature before marking READY", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const asset: any = {
    id: "asset-upload-1",
    workspaceId: "workspace-1",
    status: "UPLOADING",
    objectKey: "workspaces/workspace-1/file.png",
    mimeType: "image/png",
    sizeBytes: BigInt(png.length),
  };
  let updateCount = 0;
  const prisma: any = {
    mediaAsset: {
      findFirst: async () => asset,
      updateMany: async ({ data }: any) => { updateCount++; Object.assign(asset, data); return { count: 1 }; },
    },
  };
  const workspaces: any = { requireMember: async () => ({ role: "EDITOR" }) };
  const queue: any = {};
  const service = new MediaService(prisma, workspaces, queue);
  const originalFetch = globalThis.fetch;
  const previousS3Env = {
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_ACCESS_KEY: process.env.S3_ACCESS_KEY,
    S3_SECRET_KEY: process.env.S3_SECRET_KEY,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
  };
  process.env.S3_ENDPOINT = "https://storage.example.test";
  process.env.S3_BUCKET = "private-media";
  process.env.S3_ACCESS_KEY = "test-access";
  process.env.S3_SECRET_KEY = "test-secret";
  process.env.S3_FORCE_PATH_STYLE = "true";
  globalThis.fetch = (async (_input: any, init?: RequestInit) => {
    if (init?.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-length": String(png.length) } });
    }
    return new Response(png, { status: 206, headers: { "content-length": String(png.length) } });
  }) as typeof fetch;

  try {
    const result = await service.finalize("workspace-1", "user-1", "asset-upload-1");
    assert.deepEqual(result, { id: "asset-upload-1", status: "READY" });
    assert.equal(asset.status, "READY");
    assert.equal(updateCount, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousS3Env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("media finalize rejects content whose signature does not match the declared MIME type", async () => {
  const fakeHtml = Buffer.from("<html>");
  const asset: any = {
    id: "asset-upload-2",
    workspaceId: "workspace-1",
    status: "UPLOADING",
    objectKey: "workspaces/workspace-1/fake.png",
    mimeType: "image/png",
    sizeBytes: BigInt(fakeHtml.length),
  };
  let updateCount = 0;
  const prisma: any = {
    mediaAsset: {
      findFirst: async () => asset,
      updateMany: async () => { updateCount++; return { count: 1 }; },
    },
  };
  const workspaces: any = { requireMember: async () => ({ role: "EDITOR" }) };
  const service = new MediaService(prisma, workspaces, {} as any);
  const originalFetch = globalThis.fetch;
  const previousS3Env = {
    S3_ENDPOINT: process.env.S3_ENDPOINT,
    S3_BUCKET: process.env.S3_BUCKET,
    S3_ACCESS_KEY: process.env.S3_ACCESS_KEY,
    S3_SECRET_KEY: process.env.S3_SECRET_KEY,
    S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE,
  };
  process.env.S3_ENDPOINT = "https://storage.example.test";
  process.env.S3_BUCKET = "private-media";
  process.env.S3_ACCESS_KEY = "test-access";
  process.env.S3_SECRET_KEY = "test-secret";
  process.env.S3_FORCE_PATH_STYLE = "true";
  globalThis.fetch = (async (_input: any, init?: RequestInit) => {
    if (init?.method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-length": String(fakeHtml.length) } });
    }
    return new Response(fakeHtml, { status: 206, headers: { "content-length": String(fakeHtml.length) } });
  }) as typeof fetch;

  try {
    await assert.rejects(
      () => service.finalize("workspace-1", "user-1", "asset-upload-2"),
      /content does not match its declared media type/i,
    );
    assert.equal(updateCount, 0, "invalid media must never become READY");
    assert.equal(asset.status, "UPLOADING");
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousS3Env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
