/**
 * Operational checks (apps/api/src/ops). Storage and Redis are mocked; these
 * prove the logic, not a live deployment (CI's docker-stack e2e calls the real
 * endpoints against real Postgres/Redis/SeaweedFS).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.JWT_ACCESS_SECRET ??= "a".repeat(48);
process.env.JWT_REFRESH_SECRET ??= "b".repeat(48);
process.env.TOKEN_ENCRYPTION_KEY ??= "0".repeat(64);
process.env.S3_ENDPOINT = "https://s3.example.com";
process.env.S3_BUCKET = "media";
process.env.S3_ACCESS_KEY = "ak";
process.env.S3_SECRET_KEY = "sk";

import { OpsService } from "../src/ops/ops.service";
import { providerCallbackUrls, callbackChecklist } from "../src/social/callback-urls";

function svc(over: { beat?: string | null; ping?: boolean; db?: () => Promise<unknown> } = {}) {
  const prisma: any = { $queryRaw: over.db ?? (async () => [{ 1: 1 }]) };
  const queue: any = { ping: async () => over.ping ?? true, workerHeartbeat: async () => (over.beat === undefined ? "2026-12-17T10:00:00Z" : over.beat), publishingCounts: async () => ({ waiting: 0 }) };
  const settings: any = { status: async () => [], get: async () => "" };
  return new OpsService(prisma, queue, settings);
}

function mockFetch(handler: (url: string, method: string, body?: string) => { status: number; text?: string; headers?: Record<string, string> }) {
  const calls: string[] = [];
  (globalThis as any).fetch = async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${url.split("?")[0]}`);
    const r = handler(url, method, typeof init?.body === "string" ? init.body : undefined);
    return { ok: r.status < 400, status: r.status, text: async () => r.text ?? "", headers: { get: (k: string) => r.headers?.[k.toLowerCase()] ?? null } } as unknown as Response;
  };
  return calls;
}

test("readiness: all dependencies up → ready", async () => {
  mockFetch(() => ({ status: 404 }));
  const r = await svc().readiness();
  assert.equal(r.ready, true);
  assert.equal(r.checks.storage.ok, true, "404 for the probe key still proves storage answers");
});

test("readiness: missing worker heartbeat or storage 403 → not ready, with the reason", async () => {
  mockFetch(() => ({ status: 403 }));
  const r = await svc({ beat: null }).readiness();
  assert.equal(r.ready, false);
  assert.equal(r.checks.worker.ok, false);
  assert.match(r.checks.storage.detail ?? "", /403/);
});

test("storage check: upload, anonymous fetch of the public URL, byte compare, delete", async () => {
  process.env.MEDIA_PUBLIC_BASE_URL = "https://cdn.example.com/media";
  let stored = "";
  const calls = mockFetch((url, method, body) => {
    if (method === "PUT") { stored = body ?? ""; return { status: 200 }; }
    if (method === "GET" && url.startsWith("https://cdn.example.com/media/health/probe-")) return { status: 200, text: stored, headers: { "content-type": "text/plain" } };
    if (method === "DELETE") return { status: 204 };
    return { status: 500 };
  });
  const r = await svc().storageCheck();
  assert.equal(r.ok, true);
  assert.equal(r.publicFetch.bytesMatch, true);
  assert.deepEqual(r.warnings, []);
  assert.ok(calls.some((c) => c.startsWith("DELETE https://s3.example.com/media/health/probe-")), "probe cleaned up");
});

test("storage check: public URL not reachable / not HTTPS is reported, not hidden", async () => {
  process.env.MEDIA_PUBLIC_BASE_URL = "http://localhost:9000/media";
  mockFetch((_u, method) => (method === "GET" ? { status: 403 } : { status: 200 }));
  const r = await svc().storageCheck();
  assert.equal(r.ok, false);
  assert.equal(r.publicFetch.status, 403);
  assert.ok(r.warnings.some((w) => /HTTPS/.test(w)));
  assert.ok(r.warnings.some((w) => /private or local/.test(w)));
});

test("callback URLs come from one function and match what OAuth sends", () => {
  const u = providerCallbackUrls("https://tools.example.com/");
  assert.equal(u.facebookOAuth, "https://tools.example.com/v1/social/facebook/callback");
  assert.equal(u.youtubeOAuth, "https://tools.example.com/v1/social/youtube/callback");
  assert.equal(u.tiktokOAuth, "https://tools.example.com/v1/social/tiktok/callback");
  assert.equal(u.metaDataDeletion, "https://tools.example.com/v1/social/meta/data-deletion");
  assert.equal(callbackChecklist("https://tools.example.com").length, 5);
});
