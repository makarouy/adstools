/**
 * Carousel ads API (AdsService). MOCKED: Prisma, the workspace role check,
 * the queue and Meta (the `graph` seam). Validation happens before anything
 * is queued; the worker creates the paused ad (see apps/worker/test/ads.test.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { AdsService } from "../src/ads/ads.service";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function setup(o: { scopes?: string[]; adsSetting?: string; role?: string; adAccounts?: any[]; assets?: any[] } = {}) {
  const rows: any[] = [];
  const queued: string[] = [];
  const audits: any[] = [];
  const roleRank: Record<string, number> = { VIEWER: 0, ANALYST: 1, EDITOR: 2, ADMIN: 3, OWNER: 4 };
  const accounts = [{
    id: U(1), workspaceId: "ws", provider: "FACEBOOK", status: "ACTIVE", displayName: "Dara", createdAt: new Date(),
    providerScopes: o.scopes ?? ["pages_manage_posts", "ads_management"], tokenCiphertext: encryptSecret("USER_TOKEN"),
    profiles: [{ id: U(2), providerProfileId: "PAGE1", name: "Brand Page" }],
  }];
  const assets = o.assets ?? [
    { id: U(10), workspaceId: "ws", status: "READY", objectKey: "k/a.jpg", mimeType: "image/jpeg", fileName: "a.jpg" },
    { id: U(11), workspaceId: "ws", status: "READY", objectKey: "k/b.mp4", mimeType: "video/mp4", fileName: "b.mp4" },
  ];
  const prisma: any = {
    socialAccount: {
      findMany: async ({ where }: any) => accounts.filter((a) => a.workspaceId === where.workspaceId && a.provider === where.provider),
      findFirst: async ({ where }: any) => accounts.find((a) => a.id === where.id && a.workspaceId === where.workspaceId && a.provider === where.provider) ?? null,
    },
    mediaAsset: { findMany: async ({ where }: any) => assets.filter((a) => a.workspaceId === where.workspaceId && where.id.in.includes(a.id)) },
    adCreation: {
      create: async ({ data }: any) => { const r = { id: U(100 + rows.length), createdAt: new Date(), result: null, error: null, ...data }; rows.push(r); return r; },
      findFirst: async ({ where }: any) => rows.find((r) => r.id === where.id && r.workspaceId === where.workspaceId) ?? null,
      findMany: async ({ where }: any) => rows.filter((r) => r.workspaceId === where.workspaceId),
    },
    auditLog: { create: async ({ data }: any) => { audits.push(data); return data; } },
  };
  const workspaces: any = {
    requireMember: async (_ws: string, _u: string, min: string) => {
      if (roleRank[o.role ?? "OWNER"]! < roleRank[min]!) throw Object.assign(new Error("Insufficient role"), { status: 403 });
      return { role: o.role ?? "OWNER" };
    },
  };
  const queue: any = { enqueueAdCreation: async (id: string) => { queued.push(id); } };
  const settings: any = { get: async (k: string) => (k === "META_OPTIONAL_SCOPES" ? o.adsSetting ?? "ads_management" : "") };
  const svc = new AdsService(prisma, workspaces, queue, settings);
  const graphCalls: string[] = [];
  svc.graph = async (path, _p, token) => {
    graphCalls.push(`${path} as ${token}`);
    return { data: o.adAccounts ?? [{ id: "act_777", name: "Brand ads", currency: "USD", account_status: 1 }, { id: "act_888", name: "Old", currency: "USD", account_status: 2 }] };
  };
  return { svc, rows, queued, audits, graphCalls };
}

const body = (o: any = {}) => ({
  socialAccountId: U(1), pageProfileId: U(2), adAccountId: "act_777",
  spec: {
    name: "Spring", primaryText: "New", link: "https://shop.example.com", autoOrder: true, endCard: true,
    dailyBudget: 5, countries: ["kh"], ageMin: 18, ageMax: 65,
    cards: [
      { mediaAssetId: U(10), headline: "Shoes", link: "https://shop.example.com/s", cta: "SHOP_NOW" },
      { mediaAssetId: U(11), headline: "Film", link: "https://shop.example.com/f", cta: "WATCH_MORE" },
    ],
    ...o.spec,
  },
  ...o.top,
});

test("setup: buttons, limits, and per account the Pages and ad accounts (listed with the account's own token)", async () => {
  const { svc, graphCalls } = setup();
  const s = await svc.setup("ws", "u");
  assert.ok(s.ctas.some((c) => c.type === "SHOP_NOW"));
  assert.equal(s.adsPermissionEnabled, true);
  const [a] = s.accounts;
  assert.equal(a!.hasAdsPermission, true);
  assert.deepEqual(a!.pages, [{ profileId: U(2), pageId: "PAGE1", name: "Brand Page" }]);
  assert.deepEqual(a!.adAccounts!.map((x) => x.id), ["act_777", "act_888"]);
  assert.deepEqual(graphCalls, ["me/adaccounts as USER_TOKEN"]);

  const noScope = setup({ scopes: ["pages_manage_posts"], adsSetting: "" });
  const s2 = await noScope.svc.setup("ws", "u");
  assert.equal(s2.adsPermissionEnabled, false);
  assert.equal(s2.accounts[0]!.hasAdsPermission, false);
  assert.equal(s2.accounts[0]!.adAccounts, null);
  assert.equal(noScope.graphCalls.length, 0, "no Meta call without the permission");
});

test("create: validated, recorded (with audit), queued; countries normalized", async () => {
  const { svc, rows, queued, audits } = setup();
  const r = await svc.createCarouselAd("ws", "u", body() as any);
  assert.equal(r.status, "QUEUED");
  assert.deepEqual(queued, [rows[0].id]);
  assert.equal(rows[0].pageId, "PAGE1");
  assert.equal(rows[0].adAccountId, "act_777");
  assert.deepEqual(rows[0].spec.countries, ["KH"]);
  assert.equal(audits[0].action, "ads.carousel.create");
  assert.equal(r.currency, "USD");
  const v = await svc.get("ws", "u", rows[0].id);
  assert.equal(v.adsManagerUrl, null, "no link until the ad exists");
  await assert.rejects(svc.get("other", "u", rows[0].id), /not found/i);
});

test("create is refused — nothing queued — for each missing requirement", async () => {
  const cases: [string, ReturnType<typeof setup>, any, RegExp][] = [
    ["editor role", setup({ role: "EDITOR" }), body(), /Insufficient role/],
    ["no ads_management", setup({ scopes: ["pages_manage_posts"] }), body(), /ads_management/],
    ["ad account not accessible", setup(), body({ top: { adAccountId: "act_999" } }), /no access to that ad account/],
    ["inactive ad account", setup(), body({ top: { adAccountId: "act_888" } }), /isn't active/],
    ["page of another account", setup(), body({ top: { pageProfileId: U(3) } }), /Choose a Facebook Page/],
    ["one card", setup(), body({ spec: { cards: [body().spec.cards[0]] } }), /2–10 cards/],
    ["bad button", setup(), body({ spec: { cards: [{ ...body().spec.cards[0], cta: "CALL_NOW" }, body().spec.cards[1]] } }), /choose a button/],
    ["http link", setup(), body({ spec: { link: "http://shop.example.com" } }), /https/],
    ["asset from another workspace", setup({ assets: [{ id: U(10), workspaceId: "other", status: "READY", objectKey: "k", mimeType: "image/jpeg", fileName: "x" }] }), body(), /isn't in this workspace/],
    ["asset not ready", setup({ assets: [{ id: U(10), workspaceId: "ws", status: "PROCESSING", objectKey: null, mimeType: "video/mp4", fileName: "x.mp4" }, { id: U(11), workspaceId: "ws", status: "READY", objectKey: "k", mimeType: "video/mp4", fileName: "b.mp4" }] }), body(), /isn't ready/],
  ];
  for (const [name, s, b, re] of cases) {
    await assert.rejects(s.svc.createCarouselAd("ws", "u", b), re, name);
    assert.equal(s.queued.length, 0, name);
    assert.equal(s.rows.length, 0, name);
  }
});

test("page post mode: editors may publish; no budget/audience; only Follow / Like Page / No button", async () => {
  const pp = (o: any = {}) => body({ spec: { mode: "page_post", name: "", dailyBudget: undefined, countries: undefined, ageMin: undefined, ageMax: undefined,
    cards: [{ ...body().spec.cards[0], cta: "LIKE_PAGE" }, { ...body().spec.cards[1], cta: "FOLLOW_PAGE" }], ...o } });
  const s = setup({ role: "EDITOR" });
  const r = await s.svc.createCarouselAd("ws", "u", pp() as any);
  assert.equal(r.mode, "page_post");
  assert.equal(s.rows[0].spec.mode, "page_post");
  assert.deepEqual(s.rows[0].spec.countries, []);
  assert.equal(s.audits[0].action, "ads.carousel.page_post");
  assert.equal(s.queued.length, 1);
  const s2 = setup({ role: "EDITOR" });
  await assert.rejects(s2.svc.createCarouselAd("ws", "u", pp({ cards: [{ ...body().spec.cards[0], cta: "SHOP_NOW" }, body().spec.cards[1]] }) as any), /Follow, Like Page or No button/);
  await assert.rejects(s2.svc.createCarouselAd("ws", "u", body() as any), /Insufficient role/, "a paused ad still needs an admin");
  const setupView = await s.svc.setup("ws", "u");
  assert.deepEqual(setupView.pagePostCtas.map((c) => c.type), ["FOLLOW_PAGE", "LIKE_PAGE", "NO_BUTTON"]);
});
