/**
 * Removing a connected social account (AccountRemovalService).
 * MOCKED: Prisma is an in-memory double and email a recording stub. Proves the
 * rules: nothing changes before the emailed link is confirmed, links are
 * single-use and expire, scheduled posts block removal, and post history is kept.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AccountRemovalService } from "../src/social/account-removal.service";

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

type Row = Record<string, any>;

function world() {
  const db = {
    users: [{ id: "u1", email: "owner@example.com" }] as Row[],
    accounts: [
      { id: "fb1", workspaceId: "ws1", provider: "FACEBOOK", providerUserId: "FBU", displayName: "Dara Sok", status: "ACTIVE", tokenCiphertext: "enc", refreshCiphertext: null },
      { id: "ig1", workspaceId: "ws1", provider: "INSTAGRAM", providerUserId: "FBU", displayName: "@kampot", status: "ACTIVE", tokenCiphertext: "enc", refreshCiphertext: null },
      { id: "yt1", workspaceId: "ws1", provider: "YOUTUBE", providerUserId: "YTU", displayName: "Kampot YT", status: "ACTIVE", tokenCiphertext: "enc", refreshCiphertext: "r" },
    ] as Row[],
    profiles: [
      { id: "p-page-hist", socialAccountId: "fb1", metadata: { eligibility: {} } },
      { id: "p-page-new", socialAccountId: "fb1", metadata: {} },
      { id: "p-ig", socialAccountId: "ig1", metadata: {} },
      { id: "p-yt", socialAccountId: "yt1", metadata: {} },
    ] as Row[],
    targets: [
      { id: "t1", socialProfileId: "p-page-hist", status: "PUBLISHED" },
      { id: "t2", socialProfileId: "p-yt", status: "PUBLISHED" },
    ] as Row[],
    rules: [{ id: "r1", socialProfileId: "p-page-hist" }, { id: "r2", socialProfileId: "p-yt" }] as Row[],
    handled: [{ id: "h1", socialProfileId: "p-page-new" }] as Row[],
    tokens: [] as Row[],
    audit: [] as Row[],
  };
  const inIds = (v: any, x: string) => (v && typeof v === "object" && "in" in v ? v.in.includes(x) : v === x);
  const accountMatch = (a: Row, w: any) =>
    (!w.id || a.id === w.id) && (!w.workspaceId || a.workspaceId === w.workspaceId) &&
    (!w.providerUserId || a.providerUserId === w.providerUserId) && (!w.provider || inIds(w.provider, a.provider)) &&
    (!w.status || (w.status.not ? a.status !== w.status.not : a.status === w.status));
  const profileAccount = (p: Row) => db.accounts.find((a) => a.id === p.socialAccountId);
  const targetMatch = (t: Row, w: any) => {
    const p = db.profiles.find((x) => x.id === t.socialProfileId);
    if (w.socialProfileId && !inIds(w.socialProfileId, t.socialProfileId)) return false;
    if (w.socialProfile && (!p || !inIds(w.socialProfile.socialAccountId, p.socialAccountId))) return false;
    if (w.status && !inIds(w.status, t.status)) return false;
    return true;
  };
  const prisma: any = {
    user: { findUnique: async ({ where }: any) => db.users.find((u) => u.id === where.id) ?? null },
    socialAccount: {
      findFirst: async ({ where }: any) => db.accounts.find((a) => accountMatch(a, where)) ?? null,
      findMany: async ({ where }: any) => db.accounts.filter((a) => accountMatch(a, where)),
      update: async ({ where, data }: any) => Object.assign(db.accounts.find((a) => a.id === where.id)!, data),
      delete: async ({ where }: any) => { db.accounts = db.accounts.filter((a) => a.id !== where.id); },
    },
    socialProfile: {
      findMany: async ({ where }: any) => db.profiles.filter((p) => inIds(where.socialAccountId, p.socialAccountId)),
      updateMany: async ({ where, data }: any) => { db.profiles.filter((p) => inIds(where.id, p.id)).forEach((p) => Object.assign(p, data)); },
      deleteMany: async ({ where }: any) => { db.profiles = db.profiles.filter((p) => !inIds(where.id, p.id)); },
    },
    postTarget: {
      count: async ({ where }: any) => db.targets.filter((t) => targetMatch(t, where)).length,
      findMany: async ({ where }: any) => [...new Set(db.targets.filter((t) => targetMatch(t, where)).map((t) => t.socialProfileId))].map((socialProfileId) => ({ socialProfileId })),
    },
    autoReplyRule: { deleteMany: async ({ where }: any) => { db.rules = db.rules.filter((r) => !inIds(where.socialProfileId, r.socialProfileId)); } },
    handledComment: { deleteMany: async ({ where }: any) => { db.handled = db.handled.filter((r) => !inIds(where.socialProfileId, r.socialProfileId)); } },
    verificationToken: {
      create: async ({ data }: any) => { const row = { id: `vt${db.tokens.length}`, usedAt: null, ...data }; db.tokens.push(row); return row; },
      findUnique: async ({ where }: any) => db.tokens.find((t) => t.tokenHash === where.tokenHash) ?? null,
      delete: async ({ where }: any) => { db.tokens = db.tokens.filter((t) => t.id !== where.id); },
      updateMany: async ({ where, data }: any) => {
        const rows = db.tokens.filter((t) => (!where.id || t.id === where.id) && (!where.userId || t.userId === where.userId) &&
          (!where.subjectId || t.subjectId === where.subjectId) && (where.usedAt !== null || t.usedAt === null));
        rows.forEach((t) => Object.assign(t, data));
        return { count: rows.length };
      },
    },
    auditLog: { create: async ({ data }: any) => { db.audit.push(data); return data; } },
  };
  prisma.$transaction = async (fn: any) => fn(prisma);
  void profileAccount;
  const admins = new Set(["u1"]);
  const workspaces: any = {
    requireMember: async (_ws: string, userId: string, role: string) => {
      if (role === "ADMIN" && !admins.has(userId)) throw new Error("Forbidden: admin role required");
    },
  };
  const sent: { to: string; token: string; name: string }[] = [];
  let mailWorks = true;
  const mail: any = {
    sendSocialAccountRemoval: async (to: string, token: string, name: string) => { if (!mailWorks) return false; sent.push({ to, token, name }); return true; },
  };
  return {
    db, sent, admins,
    breakMail: () => { mailWorks = false; },
    svc: new AccountRemovalService(prisma, workspaces, mail),
  };
}

test("asking to remove changes nothing yet: one hashed single-use link is emailed to the admin", async () => {
  const w = world();
  const r = await w.svc.requestRemoval("ws1", "u1", "fb1");
  assert.equal(r.sentTo, "owner@example.com");
  assert.deepEqual(r.accounts.sort(), ["@kampot", "Dara Sok"], "Facebook login carries its Instagram account");
  assert.equal(w.sent.length, 1);
  assert.equal(w.db.tokens.length, 1);
  assert.equal(w.db.tokens[0]!.tokenHash, sha(w.sent[0]!.token), "only the hash is stored");
  assert.equal(w.db.tokens[0]!.subjectId, "fb1");
  assert.equal(w.db.accounts.length, 3, "no account touched");
  assert.equal(w.db.accounts.find((a) => a.id === "fb1")!.tokenCiphertext, "enc");
  assert.equal(w.db.rules.length, 2);
});

test("a second request invalidates the earlier link", async () => {
  const w = world();
  await w.svc.requestRemoval("ws1", "u1", "fb1");
  await w.svc.requestRemoval("ws1", "u1", "fb1");
  await assert.rejects(w.svc.confirmRemoval(w.sent[0]!.token), /invalid, already used or expired/);
  await w.svc.confirmRemoval(w.sent[1]!.token);
});

test("scheduled posts block removal before any email is sent", async () => {
  const w = world();
  w.db.targets.push({ id: "t3", socialProfileId: "p-ig", status: "SCHEDULED" });
  await assert.rejects(w.svc.requestRemoval("ws1", "u1", "fb1"), /1 scheduled or in-progress post still goes/);
  assert.equal(w.sent.length, 0);
  assert.equal(w.db.tokens.length, 0);
});

test("no email set up → refused, no link left behind, nothing removed", async () => {
  const w = world();
  w.breakMail();
  await assert.rejects(w.svc.requestRemoval("ws1", "u1", "yt1"), /couldn't be sent, so nothing was removed/);
  assert.equal(w.db.tokens.length, 0);
  assert.equal(w.db.accounts.length, 3);
});

test("non-admins can't ask", async () => {
  const w = world();
  await assert.rejects(w.svc.requestRemoval("ws1", "u2", "fb1"), /admin/);
  assert.equal(w.sent.length, 0);
});

test("confirming removes tokens, rules and unused pages, keeps pages that old posts point at", async () => {
  const w = world();
  await w.svc.requestRemoval("ws1", "u1", "fb1");
  const r = await w.svc.confirmRemoval(w.sent[0]!.token);
  assert.equal(r.keptForHistory, 1);
  // Facebook account: has a page with post history → hidden, credentials gone.
  const fb = w.db.accounts.find((a) => a.id === "fb1")!;
  assert.equal(fb.status, "REMOVED");
  assert.equal(fb.tokenCiphertext, null);
  assert.equal(fb.refreshCiphertext, null);
  assert.match(fb.providerUserId, /^removed_/, "provider identity freed for a fresh reconnect");
  // Instagram account: no history → deleted outright, with its profile.
  assert.equal(w.db.accounts.some((a) => a.id === "ig1"), false);
  assert.deepEqual(w.db.profiles.map((p) => p.id).sort(), ["p-page-hist", "p-yt"]);
  assert.deepEqual(w.db.profiles.find((p) => p.id === "p-page-hist")!.metadata, {});
  // Post history untouched; automation records for removed pages gone; other accounts untouched.
  assert.equal(w.db.targets.length, 2);
  assert.deepEqual(w.db.rules.map((r) => r.id), ["r2"]);
  assert.equal(w.db.handled.length, 0);
  assert.equal(w.db.accounts.find((a) => a.id === "yt1")!.status, "ACTIVE");
  assert.equal(w.db.audit.at(-1)!.action, "social.account.removed");
});

test("links are single-use", async () => {
  const w = world();
  await w.svc.requestRemoval("ws1", "u1", "yt1");
  await w.svc.confirmRemoval(w.sent[0]!.token);
  await assert.rejects(w.svc.confirmRemoval(w.sent[0]!.token), /invalid, already used or expired/);
});

test("expired or unknown links change nothing", async () => {
  const w = world();
  await w.svc.requestRemoval("ws1", "u1", "yt1");
  w.db.tokens[0]!.expiresAt = new Date(Date.now() - 1000);
  await assert.rejects(w.svc.confirmRemoval(w.sent[0]!.token), /expired/);
  await assert.rejects(w.svc.confirmRemoval("not-a-real-token"), /invalid/);
  assert.equal(w.db.accounts.find((a) => a.id === "yt1")!.status, "ACTIVE");
});

test("someone who lost admin rights before clicking can't confirm", async () => {
  const w = world();
  await w.svc.requestRemoval("ws1", "u1", "yt1");
  w.admins.delete("u1");
  await assert.rejects(w.svc.confirmRemoval(w.sent[0]!.token), /admin/);
  assert.equal(w.db.accounts.find((a) => a.id === "yt1")!.status, "ACTIVE");
  assert.equal(w.db.tokens[0]!.usedAt, null, "link not consumed");
});

test("a post scheduled after the email still blocks the confirm", async () => {
  const w = world();
  await w.svc.requestRemoval("ws1", "u1", "yt1");
  w.db.targets.push({ id: "t9", socialProfileId: "p-yt", status: "PENDING" });
  await assert.rejects(w.svc.confirmRemoval(w.sent[0]!.token), /Cancel or move it/);
  assert.equal(w.db.accounts.find((a) => a.id === "yt1")!.status, "ACTIVE");
});

test("describe shows what the link is for without acting", async () => {
  const w = world();
  await w.svc.requestRemoval("ws1", "u1", "yt1");
  const d = await w.svc.describe(w.sent[0]!.token);
  assert.equal(d.accountName, "Kampot YT");
  assert.equal(d.provider, "YOUTUBE");
  assert.equal(w.db.tokens[0]!.usedAt, null);
});
