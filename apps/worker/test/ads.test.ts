/**
 * Carousel ad creation through processAdCreation.
 *
 * MOCKED: Meta's Graph API (an in-memory fake that records every call and
 * returns ids), object storage and Prisma. No request reaches Meta; the
 * payload shapes are asserted against the Marketing API's documented fields.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { encryptSecret } from "@socialflow/shared";
import { GraphError, processAdCreation, type AdsDeps } from "../src/processors/ads.processor";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);

const SPEC = {
  name: "Spring launch", primaryText: "New arrivals this week", link: "https://shop.example.com",
  cards: [
    { mediaAssetId: "img1", headline: "Shoes", description: "Free delivery", link: "https://shop.example.com/shoes", cta: "SHOP_NOW" },
    { mediaAssetId: "vid1", headline: "Watch the film", link: "https://shop.example.com/film", cta: "WATCH_MORE" },
    { mediaAssetId: "img2", headline: "Newsletter", link: "https://shop.example.com/join", cta: "NO_BUTTON" },
  ],
  autoOrder: true, endCard: false, dailyBudget: 5.5, countries: ["KH"], ageMin: 20, ageMax: 45,
};

function fakePrisma(o: { spec?: unknown; result?: unknown; tokenScopes?: boolean; accountActive?: boolean } = {}) {
  const row: Record<string, any> = {
    id: "ad1", workspaceId: "ws1", socialAccountId: "sa1", pageId: "PAGE1", adAccountId: "act_777",
    status: "QUEUED", step: "queued", spec: o.spec ?? SPEC, result: o.result ?? null, error: null,
  };
  const updates: Record<string, any>[] = [];
  const prisma = {
    adCreation: {
      findUnique: async () => row,
      update: async ({ data }: any) => { Object.assign(row, JSON.parse(JSON.stringify(data))); updates.push(JSON.parse(JSON.stringify(data))); return row; },
    },
    socialProfile: {
      findFirst: async ({ where }: any) => (where.socialAccountId === "sa1" && where.providerProfileId === "PAGE1" ? { metadata: { tokenCiphertext: encryptSecret("PAGE_TOKEN") } } : null),
    },
    socialAccount: {
      findFirst: async ({ where }: any) => (o.accountActive === false || where.id !== "sa1" ? null : { id: "sa1", tokenCiphertext: encryptSecret("USER_TOKEN") }),
    },
    mediaAsset: {
      findMany: async ({ where }: any) => [
        { id: "img1", workspaceId: "ws1", status: "READY", mimeType: "image/jpeg", objectKey: "k/img1.jpg", fileName: "shoes.jpg", metadata: {} },
        { id: "img2", workspaceId: "ws1", status: "READY", mimeType: "image/png", objectKey: "k/img2.png", fileName: "join.png", metadata: {} },
        { id: "vid1", workspaceId: "ws1", status: "READY", mimeType: "video/mp4", objectKey: "k/vid1.mp4", fileName: "film.mp4", metadata: { thumbnailKey: "k/vid1.thumb.jpg" } },
      ].filter((a) => where.id.in.includes(a.id) && a.workspaceId === where.workspaceId),
    },
  };
  return { prisma, row, updates };
}

function fakeGraph(o: { currency?: string; videoStatuses?: string[]; failOn?: { path: RegExp; err: GraphError; times?: number }; accountStatus?: number; storyAfter?: number } = {}) {
  let storyPolls = 0;
  const calls: { method: "GET" | "POST"; path: string; params: Record<string, string>; token: string }[] = [];
  const statuses = [...(o.videoStatuses ?? ["processing", "ready"])];
  let failures = o.failOn?.times ?? Infinity;
  const maybeFail = (path: string) => {
    if (o.failOn && o.failOn.path.test(path) && failures > 0) { failures--; throw o.failOn.err; }
  };
  const deps: AdsDeps = {
    async graphGet(path, params, token) {
      calls.push({ method: "GET", path, params, token });
      maybeFail(path);
      if (path === "act_777") return { currency: o.currency ?? "USD", account_status: o.accountStatus ?? 1 };
      if (path === "VID9") return { status: { video_status: statuses.shift() ?? "ready" } };
      if (path === "PAGE1") return { name: "Brand Page" };
      if (path === "CR1") return ++storyPolls > (o.storyAfter ?? 0) ? { effective_object_story_id: "PAGE1_999" } : {};
      if (path === "PAGE1_999") return { is_published: true, permalink_url: "https://www.facebook.com/brandpage/posts/999" };
      return {};
    },
    async graphPost(path, params, token) {
      calls.push({ method: "POST", path, params, token });
      maybeFail(path);
      if (path.endsWith("/adimages")) return { images: { [params.name!]: { hash: `H_${params.name}` } } };
      if (path.endsWith("/advideos")) return { id: "VID9" };
      if (path.endsWith("/adcreatives")) return { id: "CR1" };
      if (path.endsWith("/campaigns")) return { id: "CMP1" };
      if (path.endsWith("/adsets")) return { id: "SET1" };
      if (path.endsWith("/ads")) return { id: "AD1" };
      if (path === "PAGE1_999") return { success: true };
      throw new Error(`unexpected ${path}`);
    },
    async readObject(key) { return Buffer.from(`bytes-of-${key}`); },
    mediaUrl: (key) => `https://media.example.com/${key}`,
    sleep: async () => {},
  };
  return { deps, calls };
}

test("creates media → carousel creative → campaign → ad set → ad, all PAUSED, with a button per card", async () => {
  const { prisma, row } = fakePrisma();
  const { deps, calls } = fakeGraph();
  const r = await processAdCreation(prisma as any, "ad1", deps);
  assert.equal(r.status, "created", row.error);
  assert.equal(row.status, "CREATED");
  assert.ok(calls.every((c) => c.token === "USER_TOKEN"), "the connected account's own token");

  const posts = calls.filter((c) => c.method === "POST").map((c) => c.path);
  assert.deepEqual(posts, ["act_777/adimages", "act_777/advideos", "act_777/adimages", "act_777/adimages", "act_777/adcreatives", "act_777/campaigns", "act_777/adsets", "act_777/ads"]);
  const p = (suffix: string) => calls.find((c) => c.method === "POST" && c.path.endsWith(suffix))!.params;

  assert.equal(p("/advideos").file_url, "https://media.example.com/k/vid1.mp4", "Meta fetches the video from our media URL");
  assert.ok(calls.filter((c) => c.path === "VID9").length >= 2, "waited until the video was ready");

  const spec = JSON.parse(p("/adcreatives").object_story_spec);
  assert.equal(spec.page_id, "PAGE1");
  assert.equal(spec.link_data.message, "New arrivals this week");
  assert.equal(spec.link_data.link, "https://shop.example.com");
  assert.equal(spec.link_data.multi_share_optimized, true);
  assert.equal(spec.link_data.multi_share_end_card, false);
  const [c1, c2, c3] = spec.link_data.child_attachments;
  assert.deepEqual(c1, { link: "https://shop.example.com/shoes", name: "Shoes", description: "Free delivery", image_hash: "H_shoes.jpg", call_to_action: { type: "SHOP_NOW", value: { link: "https://shop.example.com/shoes" } } });
  assert.equal(c2.video_id, "VID9");
  assert.equal(c2.image_hash, "H_film.mp4.jpg", "our own poster frame is the video thumbnail");
  assert.equal(c2.call_to_action.type, "WATCH_MORE");
  assert.deepEqual(c3.call_to_action, { type: "NO_BUTTON" });

  const cmp = p("/campaigns");
  assert.equal(cmp.status, "PAUSED");
  assert.equal(cmp.objective, "OUTCOME_TRAFFIC");
  assert.equal(cmp.special_ad_categories, "[]");
  assert.equal(cmp.daily_budget, "550", "5.50 USD in cents");
  const set = p("/adsets");
  assert.equal(set.status, "PAUSED");
  assert.equal(set.campaign_id, "CMP1");
  assert.equal(set.optimization_goal, "LINK_CLICKS");
  assert.deepEqual(JSON.parse(set.targeting), { geo_locations: { countries: ["KH"] }, age_min: 20, age_max: 45, targeting_automation: { advantage_audience: 0 } });
  assert.equal(set.dsa_beneficiary, undefined, "DSA fields only for EU targeting");
  const ad = p("/ads");
  assert.equal(ad.status, "PAUSED");
  assert.deepEqual(JSON.parse(ad.creative), { creative_id: "CR1" });
  assert.equal(row.result.adId, "AD1");
  assert.match(row.result.adsManagerUrl, /act=777&selected_ad_ids=AD1/);
});

test("budget uses the ad account currency's unit (JPY has no cents); EU targeting adds DSA payer/beneficiary", async () => {
  const { prisma } = fakePrisma({ spec: { ...SPEC, dailyBudget: 1500, countries: ["FR", "KH"] } });
  const { deps, calls } = fakeGraph({ currency: "JPY" });
  await processAdCreation(prisma as any, "ad1", deps);
  assert.equal(calls.find((c) => c.path.endsWith("/campaigns"))!.params.daily_budget, "1500");
  const set = calls.find((c) => c.path.endsWith("/adsets"))!.params;
  assert.equal(set.dsa_beneficiary, "Brand Page");
  assert.equal(set.dsa_payor, "Brand Page");
});

test("a retry resumes after the last created object — never a second campaign", async () => {
  const { prisma, row } = fakePrisma();
  const flaky = fakeGraph({ failOn: { path: /\/adsets$/, err: new GraphError("Service temporarily unavailable", 2, undefined, 503, true), times: 1 } });
  await assert.rejects(processAdCreation(prisma as any, "ad1", flaky.deps, { attemptsMade: 0, maxAttempts: 4 }));
  assert.equal(row.status, "PROCESSING");
  assert.equal(row.result.campaignId, "CMP1");
  assert.equal(row.result.adSetId, undefined);

  const again = fakeGraph();
  const r = await processAdCreation(prisma as any, "ad1", again.deps, { attemptsMade: 1, maxAttempts: 4 });
  assert.equal(r.status, "created");
  const posts = again.calls.filter((c) => c.method === "POST").map((c) => c.path);
  assert.deepEqual(posts, ["act_777/adsets", "act_777/ads"], "media, creative and campaign were not created again");
});

test("permission errors fail at once with what to fix; tokens never appear in the stored error", async () => {
  const { prisma, row } = fakePrisma();
  const { deps } = fakeGraph({ failOn: { path: /\/campaigns$/, err: new GraphError("(#200) Requires ads_management permission to manage the object", 200, undefined, 403) } });
  const r = await processAdCreation(prisma as any, "ad1", deps, { attemptsMade: 0, maxAttempts: 4 });
  assert.equal(r.status, "failed");
  assert.equal(row.status, "FAILED");
  assert.match(row.error, /ads_management/);
  assert.match(row.error, /Advertiser role/);
  assert.ok(!row.error.includes("USER_TOKEN"));
  assert.equal(row.result.creativeId, "CR1", "what was created is kept for reference");
});

test("Meta's user-facing message is shown for invalid parameters (e.g. budget too low)", async () => {
  const { prisma, row } = fakePrisma();
  const { deps } = fakeGraph({ failOn: { path: /\/campaigns$/, err: new GraphError("Your budget is too low: The minimum budget for this ad set is $1.00.", 100, 1885272, 400) } });
  await processAdCreation(prisma as any, "ad1", deps, { attemptsMade: 0, maxAttempts: 4 });
  assert.equal(row.status, "FAILED");
  assert.match(row.error, /budget is too low/);
});

test("inactive ad account, disconnected Facebook account, failed video processing: clear failures", async () => {
  const a = fakePrisma();
  await processAdCreation(a.prisma as any, "ad1", fakeGraph({ accountStatus: 2 }).deps);
  assert.match(a.row.error, /ad account isn't active/);

  const b = fakePrisma({ accountActive: false });
  await processAdCreation(b.prisma as any, "ad1", fakeGraph().deps);
  assert.match(b.row.error, /no longer connected/);

  const c = fakePrisma();
  await processAdCreation(c.prisma as any, "ad1", fakeGraph({ videoStatuses: ["processing", "error"] }).deps);
  assert.equal(c.row.status, "FAILED");
  assert.match(c.row.error, /couldn't process a video/);
});

test("already created or failed: the job does nothing", async () => {
  const { prisma, row } = fakePrisma();
  row.status = "CREATED";
  const { deps, calls } = fakeGraph();
  assert.equal((await processAdCreation(prisma as any, "ad1", deps)).status, "skipped");
  assert.equal(calls.length, 0);
});

const PAGE_SPEC = { ...SPEC, mode: "page_post", name: "", dailyBudget: 0, countries: [], ageMin: 0, ageMax: 0,
  cards: [{ ...SPEC.cards[0]!, cta: "LIKE_PAGE" }, { ...SPEC.cards[1]!, cta: "FOLLOW_PAGE" }, { ...SPEC.cards[2]!, cta: "NO_BUTTON" }] };

test("page post: the carousel is published on the Page with Follow / Like Page buttons — no campaign, ad set or ad", async () => {
  const { prisma, row } = fakePrisma({ spec: PAGE_SPEC });
  const { deps, calls } = fakeGraph({ storyAfter: 1 });
  const r = await processAdCreation(prisma as any, "ad1", deps);
  assert.equal(r.status, "published", row.error);
  assert.equal(row.status, "CREATED");
  const posts = calls.filter((c) => c.method === "POST").map((c) => c.path);
  assert.deepEqual(posts, ["act_777/adimages", "act_777/advideos", "act_777/adimages", "act_777/adimages", "act_777/adcreatives", "PAGE1_999"]);
  assert.ok(!posts.some((x) => /campaigns|adsets|\/ads$/.test(x)), "no ad objects");
  const kids = JSON.parse(calls.find((c) => c.path.endsWith("/adcreatives"))!.params.object_story_spec).link_data.child_attachments;
  assert.deepEqual(kids.map((k: any) => k.call_to_action), [{ type: "LIKE_PAGE", value: { page: "PAGE1" } }, { type: "FOLLOW_PAGE", value: { page: "PAGE1" } }, { type: "NO_BUTTON" }]);
  const publish = calls.find((c) => c.method === "POST" && c.path === "PAGE1_999")!;
  assert.deepEqual(publish.params, { is_published: "true" });
  assert.equal(publish.token, "PAGE_TOKEN", "published with the Page's own token");
  assert.equal(row.result.postId, "PAGE1_999");
  assert.equal(row.result.postUrl, "https://www.facebook.com/brandpage/posts/999");
  assert.equal(row.result.campaignId, undefined);
});

test("page post: if Meta refuses to publish it, the error says nothing was published and no ad was created", async () => {
  const { prisma, row } = fakePrisma({ spec: PAGE_SPEC });
  const { deps } = fakeGraph({ failOn: { path: /^PAGE1_999$/, err: new GraphError("(#100) This post can't be published", 100, undefined, 400) } });
  await processAdCreation(prisma as any, "ad1", deps, { attemptsMade: 0, maxAttempts: 4 });
  assert.equal(row.status, "FAILED");
  assert.match(row.error, /refused to publish it on the Page/);
  assert.match(row.error, /no ad was created/);
});
