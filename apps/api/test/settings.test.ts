/**
 * SettingsService tests. Prisma is an in-memory double; @prisma/client stubbed
 * via tsconfig paths. Verifies encrypted storage, env fallback, unset-on-empty,
 * and that status() masks secrets while exposing non-secret values.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { decryptSecret } from "@socialflow/shared";
import { SettingsService } from "../src/settings/settings.service";

process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);

function makeFake() {
  const rows = new Map<string, { key: string; value: string }>();
  const prisma: any = {
    platformSetting: {
      findUnique: async ({ where }: any) => rows.get(where.key) ?? null,
      findMany: async () => [...rows.values()],
      upsert: async ({ where, create, update }: any) => {
        if (rows.has(where.key)) rows.set(where.key, { key: where.key, value: update.value });
        else rows.set(where.key, create);
        return rows.get(where.key);
      },
      deleteMany: async ({ where }: any) => { rows.delete(where.key); return { count: 1 }; },
    },
  };
  return { svc: new SettingsService(prisma), rows };
}

test("setMany stores secrets encrypted (not plaintext) and get() decrypts", async () => {
  const f = makeFake();
  await f.svc.setMany({ META_APP_SECRET: "super-secret" });
  const stored = f.rows.get("META_APP_SECRET")!.value;
  assert.notEqual(stored, "super-secret", "stored encrypted");
  assert.equal(decryptSecret(stored), "super-secret");
  assert.equal(await f.svc.get("META_APP_SECRET"), "super-secret");
});

test("get() falls back to the environment when unset", async () => {
  const f = makeFake();
  process.env.GOOGLE_CLIENT_ID = "env-google-id";
  assert.equal(await f.svc.get("GOOGLE_CLIENT_ID"), "env-google-id");
  await f.svc.setMany({ GOOGLE_CLIENT_ID: "db-google-id" }); // DB wins over env
  assert.equal(await f.svc.get("GOOGLE_CLIENT_ID"), "db-google-id");
  delete process.env.GOOGLE_CLIENT_ID;
});

test("an empty value unsets the key (falls back to env again)", async () => {
  const f = makeFake();
  await f.svc.setMany({ TIKTOK_CLIENT_KEY: "ck" });
  assert.equal(await f.svc.get("TIKTOK_CLIENT_KEY"), "ck");
  await f.svc.setMany({ TIKTOK_CLIENT_KEY: "" });
  assert.equal(f.rows.has("TIKTOK_CLIENT_KEY"), false);
});

test("unknown keys are ignored", async () => {
  const f = makeFake();
  await f.svc.setMany({ NOT_A_REAL_KEY: "x" } as any);
  assert.equal(f.rows.size, 0);
});

test("status masks secrets but reveals non-secret values", async () => {
  const f = makeFake();
  await f.svc.setMany({ META_APP_SECRET: "sek", META_APP_ID: "123", ADMIN_EMAILS: "ops@acme.com" });
  const status = await f.svc.status();
  const secret = status.find((s) => s.key === "META_APP_SECRET")!;
  const id = status.find((s) => s.key === "META_APP_ID")!;
  const emails = status.find((s) => s.key === "ADMIN_EMAILS")!;
  assert.equal(secret.configured, true);
  assert.equal(secret.value, null, "secret value never returned");
  assert.equal(id.value, "123", "non-secret id revealed");
  assert.equal(emails.value, "ops@acme.com");
  // whole payload carries no decrypted secret
  assert.equal(JSON.stringify(status).includes("sek"), false);
});
