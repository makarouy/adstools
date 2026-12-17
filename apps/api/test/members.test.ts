/**
 * MembersService tests. Prisma is an in-memory double; MailService is real
 * (records to outbox). @prisma/client is stubbed via tsconfig paths.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { MembersService } from "../src/members/members.service";
import { MailService } from "../src/mail/mail.service";

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

function makeFake(opts: { seatLimit?: number | null; members?: any[]; invites?: any[]; owner?: string } = {}) {
  const members = opts.members ?? [{ workspaceId: "ws", userId: "owner", role: "OWNER" }];
  const invites: any[] = opts.invites ?? [];
  const users = new Map<string, any>([["owner", { id: "owner", email: "owner@x.com", name: "Owner" }]]);
  const ws = { id: "ws", ownerId: opts.owner ?? "owner" };

  const prisma: any = {
    workspace: { findUnique: async () => ws },
    workspaceMember: {
      count: async () => members.length,
      findUnique: async ({ where }: any) => members.find((m) => m.userId === where.workspaceId_userId.userId) ?? null,
      findMany: async () => members.map((m) => ({ ...m, user: users.get(m.userId) ?? { id: m.userId, email: `${m.userId}@x.com`, name: m.userId } })),
      create: async ({ data }: any) => { members.push(data); return data; },
      update: async ({ where, data }: any) => { const m = members.find((x) => x.userId === where.workspaceId_userId.userId); Object.assign(m, data); return m; },
      delete: async ({ where }: any) => { const i = members.findIndex((x) => x.userId === where.workspaceId_userId.userId); members.splice(i, 1); return {}; },
    },
    workspaceInvite: {
      count: async () => invites.filter((i) => !i.acceptedAt && !i.revokedAt).length,
      findMany: async () => invites,
      findFirst: async ({ where }: any) => invites.find((i) => i.id === where.id) ?? null,
      findUnique: async ({ where }: any) => invites.find((i) => i.tokenHash === where.tokenHash) ?? null,
      create: async ({ data }: any) => { const r = { id: `inv${invites.length}`, ...data }; invites.push(r); return r; },
      update: async ({ where, data }: any) => { const r = invites.find((i) => i.id === where.id); Object.assign(r, data); return r; },
    },
    user: { findUnique: async ({ where }: any) => [...users.values()].find((u) => u.email === where.email || u.id === where.id) ?? null },
  };
  const workspaces: any = { requireMember: async () => ({ role: "ADMIN" }) };
  const entitlements: any = {
    assertWithinCountLimit: async (_ws: string, _f: string, current: number) => {
      const lim = opts.seatLimit;
      if (lim != null && current + 1 > lim) { const e: any = new Error("Plan limit reached"); throw e; }
    },
  };
  const mail = new MailService();
  return { svc: new MembersService(prisma, workspaces, entitlements, mail), members, invites, mail };
}

test("invite creates a pending invite and emails a link", async () => {
  const f = makeFake({ seatLimit: 5 });
  const r = await f.svc.invite("ws", "owner", "New@Person.com", "EDITOR");
  assert.equal(r.email, "new@person.com");
  assert.equal(f.invites.length, 1);
  assert.ok(f.mail.outbox.get("new@person.com")?.subject.match(/invited/i));
});

test("invite is blocked when the seat limit is reached", async () => {
  const f = makeFake({ seatLimit: 1 }); // owner already fills the 1 seat
  await assert.rejects(() => f.svc.invite("ws", "owner", "x@y.com", "EDITOR"), /Plan limit/);
  assert.equal(f.invites.length, 0);
});

test("accepting a valid invite creates a membership and consumes it", async () => {
  const f = makeFake({ seatLimit: 10 });
  const raw = "invitetoken1234567890";
  f.invites.push({ id: "inv1", tokenHash: sha(raw), workspaceId: "ws", role: "ANALYST", acceptedAt: null, revokedAt: null, expiresAt: new Date(Date.now() + 1e6) });
  const r = await f.svc.acceptInvite("newuser", raw);
  assert.equal(r.workspaceId, "ws");
  assert.ok(f.members.some((m) => m.userId === "newuser" && m.role === "ANALYST"));
  assert.ok(f.invites.find((i) => i.id === "inv1").acceptedAt);
});

test("accepting an expired invite is rejected", async () => {
  const f = makeFake();
  const raw = "expiredinvite1234567890";
  f.invites.push({ id: "inv1", tokenHash: sha(raw), workspaceId: "ws", role: "EDITOR", acceptedAt: null, revokedAt: null, expiresAt: new Date(Date.now() - 1000) });
  await assert.rejects(() => f.svc.acceptInvite("u", raw), /invalid or has expired/);
});

test("the workspace owner cannot be demoted or removed", async () => {
  const f = makeFake();
  await assert.rejects(() => f.svc.changeRole("ws", "owner", "owner", "VIEWER"), /owner's role can't be changed/);
  await assert.rejects(() => f.svc.removeMember("ws", "owner", "owner"), /owner can't be removed/);
});

test("changeRole and removeMember work for a normal member", async () => {
  const f = makeFake({ members: [{ workspaceId: "ws", userId: "owner", role: "OWNER" }, { workspaceId: "ws", userId: "bob", role: "VIEWER" }] });
  await f.svc.changeRole("ws", "owner", "bob", "EDITOR");
  assert.equal(f.members.find((m) => m.userId === "bob").role, "EDITOR");
  await f.svc.removeMember("ws", "owner", "bob");
  assert.ok(!f.members.some((m) => m.userId === "bob"));
});
