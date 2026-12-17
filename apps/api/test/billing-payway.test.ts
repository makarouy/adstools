/**
 * PayWayService callback tests. The hash is verified with the real shared
 * helper; Prisma is an in-memory double. @prisma/client is stubbed via tsconfig
 * paths. No live PayWay call is made.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { paywayHash } from "@socialflow/shared";
import { PayWayService } from "../src/billing/payway.service";

process.env.PAYWAY_MERCHANT_ID = "ec123";
process.env.PAYWAY_API_KEY = "test_api_key";
process.env.JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET ?? "test-access-secret-xxxxxxxxxxxx";
process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET ?? "test-refresh-secret-xxxxxxxxxxx";
process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);

function makeFake() {
  const upserts: any[] = [];
  const events = new Map<string, any>();
  events.set("payway:t1", { provider: "payway", eventId: "t1", payload: { workspaceId: "ws", planCode: "pro" } });
  const prisma: any = {
    webhookEvent: {
      findUnique: async ({ where }: any) => events.get(`payway:${where.provider_eventId.eventId}`) ?? null,
      create: async () => ({}),
    },
    entitlement: { upsert: async ({ create }: any) => { upserts.push(create); return create; } },
    workspace: { findUnique: async () => ({ id: "ws" }) },
  };
  const workspaces: any = { requireMember: async () => ({}) };
  const settings:any={get:async(k:string)=>process.env[k]??""};
  return { svc: new PayWayService(prisma, workspaces, settings), upserts };
}

test("handleCallback activates the plan on a valid success hash", async () => {
  const f = makeFake();
  const body: Record<string, string> = { tran_id: "t1", status: "0" };
  body.hash = paywayHash("test_api_key", body, ["tran_id", "status"]);
  const r = await f.svc.handleCallback(body);
  assert.deepEqual(r, { received: true });
  assert.ok(f.upserts.length > 0, "entitlements were applied");
});

test("handleCallback rejects a tampered hash", async () => {
  const f = makeFake();
  await assert.rejects(() => f.svc.handleCallback({ tran_id: "t1", status: "0", hash: "bad" }), /Invalid PayWay signature/);
  assert.equal(f.upserts.length, 0);
});

test("handleCallback ignores a non-success status without activating", async () => {
  const f = makeFake();
  const body: Record<string, string> = { tran_id: "t1", status: "1" };
  body.hash = paywayHash("test_api_key", body, ["tran_id", "status"]);
  const r = await f.svc.handleCallback(body);
  assert.deepEqual(r, { received: true });
  assert.equal(f.upserts.length, 0);
});
