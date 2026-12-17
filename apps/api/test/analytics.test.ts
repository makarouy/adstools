/**
 * AnalyticsService tests. Prisma is an in-memory double; the insights APIs are
 * mocked (fetch); @prisma/client is stubbed via tsconfig paths. Verifies the
 * entitlement gate, the per-provider refresh storing verbatim snapshots (and
 * skipping targets without a real provider id), and the summary aggregation.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { AnalyticsService } from "../src/analytics/analytics.service";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? "test-access-secret-xxxxxxxxxxxx";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? "test-refresh-secret-xxxxxxxxxxx";
const TOKEN = encryptSecret("PAGE_TOKEN");

function fbTarget(id: string, providerPostId: string | null) {
  return {
    id, status: "PUBLISHED",
    job: { result: { providerPostId } },
    socialProfile: { name: "Page", metadata: { tokenCiphertext: TOKEN }, socialAccount: { id: "acc1", provider: "FACEBOOK" } },
    post: { id: `p_${id}`, caption: `cap ${id}` },
    metrics: [] as any[],
  };
}

function makeFake(targets: any[], analyticsLimit: number | null = 1) {
  const created: any[] = [];
  const prisma: any = {
    postTarget: { findMany: async () => targets },
    postMetric: { create: async ({ data }: any) => { created.push(data); return data; } },
    socialAccount: { update: async () => ({}) },
  };
  const workspaces: any = { requireMember: async () => ({ role: "ADMIN" }) };
  const entitlements: any = { limit: async () => analyticsLimit };
  const settings:any={get:async(k:string)=>process.env[k]??""};
  return { svc: new AnalyticsService(prisma, workspaces, entitlements, settings), created };
}

function mockInsights(json: unknown) {
  (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => json } as unknown as Response);
}

test("refresh is blocked when the analytics entitlement is 0", async () => {
  const f = makeFake([fbTarget("a", "PID")], 0);
  await assert.rejects(() => f.svc.refresh("ws", "u"), /isn't included in your plan/);
});

test("refresh stores a verbatim Facebook snapshot and skips targets with no provider id", async () => {
  const f = makeFake([fbTarget("a", "PID"), fbTarget("b", null)]);
  mockInsights({
    shares: { count: 2 },
    likes: { summary: { total_count: 9 } },
    comments: { summary: { total_count: 1 } },
    insights: { data: [{ name: "post_impressions", values: [{ value: 300 }] }] },
  });
  const r = await f.svc.refresh("ws", "u");
  assert.equal(r.refreshed, 1); // only the target with a provider id
  assert.equal(f.created.length, 1);
  assert.equal(f.created[0].postTargetId, "a");
  assert.equal(f.created[0].provider, "FACEBOOK");
  assert.deepEqual(f.created[0].metrics, { impressions: 300, likes: 9, comments: 1, shares: 2 });
});

test("refresh records a per-target failure without aborting the batch", async () => {
  const f = makeFake([fbTarget("a", "PID")]);
  (globalThis as any).fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: "bad", code: 100 } }) } as unknown as Response);
  const r = await f.svc.refresh("ws", "u");
  assert.equal(r.refreshed, 0);
  assert.equal(r.failed, 1);
  assert.equal(r.failures[0]!.postTargetId, "a");
});

test("summary returns latest snapshot per target and sums the metrics", async () => {
  const a = fbTarget("a", "PID1");
  a.metrics = [{ metrics: { impressions: 100, likes: 10 }, fetchedAt: new Date() }];
  const b = fbTarget("b", "PID2");
  b.metrics = [{ metrics: { impressions: 50, likes: 4 }, fetchedAt: new Date() }];
  const f = makeFake([a, b]);
  const s = await f.svc.summary("ws", "u");
  assert.equal(s.rows.length, 2);
  assert.deepEqual(s.totals, { impressions: 150, likes: 14 });
  assert.equal(s.analyticsEnabled, true);
});

test("refresh resolves the TikTok insights id from the stored public post id", async () => {
  process.env.TIKTOK_CLIENT_KEY = "ck"; process.env.TIKTOK_CLIENT_SECRET = "cs";
  const t = {
    id: "tt", status: "PUBLISHED",
    job: { result: { providerPostId: "PUBLISH_ID", responseMetadata: { tiktokPostId: "VIDEO123" } } },
    socialProfile: { name: "TikTok", metadata: {}, socialAccount: { id: "acc1", provider: "TIKTOK", refreshCiphertext: TOKEN } },
    post: { id: "p", caption: "c" }, metrics: [],
  };
  const f = makeFake([t]);
  (globalThis as any).fetch = async (input: URL | string) => {
    const url = String(input);
    if (url.includes("/oauth/token/")) return { ok: true, status: 200, json: async () => ({ access_token: "AT", expires_in: 86400 }) } as any;
    // video/query
    return { ok: true, status: 200, json: async () => ({ data: { videos: [{ view_count: 10, like_count: 2, comment_count: 1, share_count: 0 }] }, error: { code: "ok" } }) } as any;
  };
  const r = await f.svc.refresh("ws", "u");
  assert.equal(r.refreshed, 1);
  assert.equal(f.created[0].provider, "TIKTOK");
  assert.equal(f.created[0].providerPostId, "VIDEO123"); // the public video id, not publish_id
  assert.deepEqual(f.created[0].metrics, { views: 10, likes: 2, comments: 1, shares: 0 });
});

test("trends aggregates the latest snapshot per target per day into series", async () => {
  const day = (d: string) => new Date(`${d}T12:00:00Z`);
  const snaps = [
    { postTargetId: "a", fetchedAt: day("2024-01-01"), metrics: { likes: 5 } },
    { postTargetId: "a", fetchedAt: day("2024-01-02"), metrics: { likes: 8 } },
    { postTargetId: "b", fetchedAt: day("2024-01-02"), metrics: { likes: 2 } },
  ];
  const prisma: any = { postMetric: { findMany: async () => snaps } };
  const workspaces: any = { requireMember: async () => ({}) };
  const entitlements: any = { limit: async () => 1 };
  const svc = new (await import("../src/analytics/analytics.service")).AnalyticsService(prisma, workspaces, entitlements, { get: async (k:string)=>process.env[k]??"" } as any);
  const r = await svc.trends("ws", "u", 365);
  const likes = r.series.find((s: any) => s.metric === "likes")!;
  assert.deepEqual(r.days, ["2024-01-01", "2024-01-02"]);
  assert.equal(likes.points.find((p: any) => p.date === "2024-01-01")!.value, 5);
  assert.equal(likes.points.find((p: any) => p.date === "2024-01-02")!.value, 10); // 8 (a) + 2 (b)
});
