/**
 * AdminService + AdminGuard tests. Prisma is an in-memory double; @prisma/client
 * is stubbed via tsconfig paths. Verifies fleet aggregates and that the guard
 * only admits platform admins (flag or ADMIN_EMAILS).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AdminService } from "../src/admin/admin.service";
import { AdminGuard } from "../src/admin/admin.guard";

function overviewPrisma() {
  return {
    user: { count: async () => 3 },
    workspace: { count: async () => 2 },
    post: { count: async () => 9 },
    payment: { aggregate: async () => ({ _sum: { amountCents: 4500 }, _count: 3 }) },
    publishJob: {
      groupBy: async () => [
        { status: "SUCCEEDED", _count: { _all: 7 } },
        { status: "FAILED", _count: { _all: 1 } },
        { status: "NEEDS_RECONCILIATION", _count: { _all: 2 } },
      ],
      findMany: async () => [{ id: "j1", lastError: "token expired", createdAt: new Date() }],
      count: async () => 2,
    },
  } as any;
}

test("overview aggregates totals, queue health, revenue and failures", async () => {
  const svc = new AdminService(overviewPrisma());
  const o = await svc.overview();
  assert.equal(o.totals.users, 3);
  assert.equal(o.totals.workspaces, 2);
  assert.equal(o.totals.revenueCents, 4500);
  assert.equal(o.totals.payingCustomers, 3);
  assert.equal(o.queue.SUCCEEDED, 7);
  assert.equal(o.queue.FAILED, 1);
  assert.equal(o.needsReconciliation, 2);
  assert.equal(o.recentFailures.length, 1);
  assert.equal(o.recentFailures[0]!.error, "token expired");
});

test("listUsers projects membership counts and flags (no secrets)", async () => {
  const prisma: any = {
    user: {
      findMany: async () => [{
        id: "u1", name: "A", email: "a@b.com", status: "ACTIVE", isPlatformAdmin: true,
        emailVerifiedAt: new Date(), twoFactorEnabledAt: null, createdAt: new Date(), _count: { memberships: 2 },
      }],
    },
  };
  const rows = await new AdminService(prisma).listUsers();
  assert.equal(rows[0]!.workspaces, 2);
  assert.equal(rows[0]!.emailVerified, true);
  assert.equal(rows[0]!.twoFactor, false);
  assert.equal(JSON.stringify(rows[0]).includes("passwordHash"), false);
  assert.equal(JSON.stringify(rows[0]).includes("twoFactorSecret"), false);
});

/* ---- guard ---- */
function ctx(userId: string) {
  return { switchToHttp: () => ({ getRequest: () => ({ user: { userId, email: "x@y.com" } }) }) } as any;
}

const envSettings: any = { get: async (k: string) => process.env[k] ?? "" };

test("AdminGuard allows a platform admin and blocks a normal user", async () => {
  const prisma: any = {
    user: { findUnique: async ({ where }: any) => (where.id === "admin" ? { id: "admin", email: "a@b.com", isPlatformAdmin: true } : { id: where.id, email: "n@b.com", isPlatformAdmin: false }) },
  };
  const guard = new AdminGuard(prisma, envSettings);
  assert.equal(await guard.canActivate(ctx("admin")), true);
  await assert.rejects(() => guard.canActivate(ctx("nobody")), /admin access required/);
});

test("AdminGuard honours the ADMIN_EMAILS setting (via SettingsService)", async () => {
  const prisma: any = { user: { findUnique: async () => ({ id: "u", email: "ops@acme.com", isPlatformAdmin: false }) } };
  const settings: any = { get: async (k: string) => (k === "ADMIN_EMAILS" ? "boss@acme.com, ops@acme.com" : "") };
  assert.equal(await new AdminGuard(prisma, settings).canActivate(ctx("u")), true);
});
