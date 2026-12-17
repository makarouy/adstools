/**
 * Permission re-consent (SocialService.startReconsent + callbacks).
 * MOCKED: provider HTTP (Graph / Google / TikTok) is a fetch stub and Prisma an
 * in-memory double. Proves the safety rules, not live provider behaviour.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SocialService } from "../src/social/social.service";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
process.env.API_URL = "https://tools.example.com";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? "test-access-secret";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? "test-refresh-secret";

function makeService(account: { id: string; provider: string; providerUserId: string; displayName: string }) {
  const states: any[] = [];
  const writes: string[] = [];
  const prisma: any = {
    socialOAuthState: {
      deleteMany: async () => ({ count: 0 }),
      create: async ({ data }: any) => { states.push({ id: `st${states.length}`, consumedAt: null, ...data }); return data; },
      findUnique: async ({ where }: any) => states.find((s) => s.tokenHash === where.tokenHash) ?? null,
      updateMany: async ({ where, data }: any) => {
        const s = states.find((x) => x.id === where.id && x.consumedAt === null);
        if (!s) return { count: 0 };
        Object.assign(s, data);
        return { count: 1 };
      },
    },
    socialAccount: {
      findFirst: async ({ where }: any) => (where.id === account.id && where.workspaceId === "ws1" ? account : null),
      findUnique: async () => null,
      upsert: async () => { writes.push("socialAccount.upsert"); return { id: account.id }; },
      count: async () => 0,
    },
    socialProfile: {
      upsert: async () => { writes.push("socialProfile.upsert"); return {}; },
      findMany: async () => [],
    },
  };
  const workspaces: any = { requireMember: async () => undefined };
  const entitlements: any = { assertWithinCountLimit: async () => undefined };
  const settings: any = {
    get: async (k: string) => ({ META_APP_ID: "APP", META_APP_SECRET: "SECRET", GOOGLE_CLIENT_ID: "GID", GOOGLE_CLIENT_SECRET: "GS", TIKTOK_CLIENT_KEY: "TK", TIKTOK_CLIENT_SECRET: "TS", META_OPTIONAL_SCOPES: "ads_read" } as Record<string, string>)[k] ?? "",
  };
  return { svc: new SocialService(prisma, workspaces, entitlements, settings), states, writes };
}

function stubFetch(routes: Record<string, unknown>) {
  (globalThis as { fetch: unknown }).fetch = async (input: URL | string) => {
    const u = new URL(String(input));
    const key = Object.keys(routes).find((k) => u.href.includes(k));
    if (!key) throw new Error(`unexpected request ${u.href}`);
    return { ok: true, status: 200, json: async () => routes[key] } as unknown as Response;
  };
}

const stateFrom = (url: string) => new URL(url).searchParams.get("state")!;

test("Meta re-consent URL: auth_type=rerequest, catalog scopes incl. approved optional, state bound to the account", async () => {
  const { svc, states } = makeService({ id: "acc1", provider: "FACEBOOK", providerUserId: "FBU1", displayName: "Jane" });
  const url = new URL(await svc.startReconsent("ws1", "u1", "acc1"));
  assert.equal(url.searchParams.get("auth_type"), "rerequest");
  const scopes = url.searchParams.get("scope")!.split(",");
  assert.ok(scopes.includes("instagram_content_publish"));
  assert.ok(scopes.includes("ads_read"), "operator-approved optional scope requested");
  assert.ok(!scopes.includes("pages_manage_engagement"), "not requested once the operator set the optional list");
  assert.equal(states[0].accountId, "acc1");
  assert.equal(states[0].intent, "reconsent");
  assert.equal(states[0].tokenHash, createHash("sha256").update(url.searchParams.get("state")!).digest("hex"), "only the hash is stored");
});

test("Instagram accounts re-consent through the same Meta login", async () => {
  const { svc } = makeService({ id: "acc2", provider: "INSTAGRAM", providerUserId: "FBU1", displayName: "Jane (Instagram)" });
  assert.match(await svc.startReconsent("ws1", "u1", "acc2"), /facebook\.com\/v[\d.]+\/dialog\/oauth/);
});

test("Meta callback signed in as a different Facebook user → rejected before any write", async () => {
  const { svc, writes } = makeService({ id: "acc1", provider: "FACEBOOK", providerUserId: "FBU1", displayName: "Jane" });
  const state = stateFrom(await svc.startReconsent("ws1", "u1", "acc1"));
  stubFetch({ "oauth/access_token": { access_token: "T", expires_in: 3600 }, "/me?": { id: "SOMEONE_ELSE", name: "Bob" } });
  await assert.rejects(svc.handleFacebookCallback("code", state), /different account than "Jane".*Nothing was changed/);
  assert.deepEqual(writes, []);
});

test("YouTube callback for a different channel → rejected before any write", async () => {
  const { svc, writes } = makeService({ id: "acc3", provider: "YOUTUBE", providerUserId: "UC_MINE", displayName: "My Channel" });
  const url = new URL(await svc.startReconsent("ws1", "u1", "acc3"));
  assert.equal(url.searchParams.get("prompt"), "consent");
  stubFetch({
    "oauth2.googleapis.com/token": { access_token: "A", refresh_token: "R", expires_in: 3600, scope: "https://www.googleapis.com/auth/youtube.upload" },
    "youtube/v3/channels": { items: [{ id: "UC_OTHER", snippet: { title: "Other" } }] },
  });
  await assert.rejects(svc.handleYouTubeCallback("code", url.searchParams.get("state")!), /different account/);
  assert.deepEqual(writes, []);
});

test("TikTok callback for a different open_id → rejected before any write", async () => {
  const { svc, writes } = makeService({ id: "acc4", provider: "TIKTOK", providerUserId: "OPEN_MINE", displayName: "@me" });
  const state = stateFrom(await svc.startReconsent("ws1", "u1", "acc4"));
  stubFetch({
    "oauth/token": { access_token: "A", refresh_token: "R", expires_in: 3600, open_id: "OPEN_OTHER", scope: "user.info.basic" },
    "creator_info": { data: { creator_username: "other", creator_nickname: "Other" }, error: { code: "ok" } },
    "user/info": { data: { user: { open_id: "OPEN_OTHER", display_name: "Other" } }, error: { code: "ok" } },
  });
  await assert.rejects(svc.handleTikTokCallback("code", state), /different account/);
  assert.deepEqual(writes, []);
});

test("re-consent for an account in another workspace is refused", async () => {
  const { svc } = makeService({ id: "acc1", provider: "FACEBOOK", providerUserId: "FBU1", displayName: "Jane" });
  await assert.rejects(svc.startReconsent("ws-other", "u1", "acc1"), /not found/);
});

test("a state can be used only once", async () => {
  const { svc } = makeService({ id: "acc1", provider: "FACEBOOK", providerUserId: "FBU1", displayName: "Jane" });
  const state = stateFrom(await svc.startReconsent("ws1", "u1", "acc1"));
  stubFetch({ "oauth/access_token": { access_token: "T" }, "/me?": { id: "SOMEONE_ELSE", name: "Bob" } });
  await assert.rejects(svc.handleFacebookCallback("code", state), /different account/);
  await assert.rejects(svc.handleFacebookCallback("code", state), /Expired or invalid OAuth state/);
});
