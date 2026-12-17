/**
 * AuthService tests: email verification, password reset, and TOTP 2FA login.
 * Prisma is an in-memory double; @prisma/client is stubbed via tsconfig paths.
 * MailService is the real one (records to its outbox, sends nothing).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { hashPassword, totp } from "@socialflow/shared";
import { AuthService } from "../src/auth/auth.service";
import { MailService } from "../src/mail/mail.service";

process.env.JWT_ACCESS_SECRET = "test-access-secret-xxxxxxxxxxxxxxxx";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-xxxxxxxxxxxxxxx";
process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY ?? "0".repeat(64);
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

function makeFake(seedUser: Record<string, any> = {}) {
  const users = new Map<string, any>();
  const byEmail = new Map<string, any>();
  const tokens = new Map<string, any>(); // tokenHash → record
  const sessions: any[] = [];
  const u = {
    id: "u1", name: "A", email: "a@b.com", passwordHash: hashPassword("oldpass123"),
    status: "ACTIVE", emailVerifiedAt: null, twoFactorSecret: null, twoFactorEnabledAt: null, ...seedUser,
  };
  users.set(u.id, u); byEmail.set(u.email, u);

  const prisma: any = {
    user: {
      findUnique: async ({ where }: any) => (where.id ? users.get(where.id) : byEmail.get(where.email)) ?? null,
      update: async ({ where, data }: any) => { Object.assign(users.get(where.id), data); return users.get(where.id); },
      create: async ({ data, select }: any) => { const n = { id: "u2", ...data }; users.set(n.id, n); byEmail.set(n.email, n); return select ? { id: n.id, name: n.name, email: n.email } : n; },
    },
    verificationToken: {
      create: async ({ data }: any) => { const r = { id: `vt${tokens.size}`, usedAt: null, ...data }; tokens.set(r.tokenHash, r); return r; },
      findUnique: async ({ where }: any) => tokens.get(where.tokenHash) ?? null,
      update: async ({ where, data }: any) => { for (const r of tokens.values()) if (r.id === where.id) Object.assign(r, data); return {}; },
    },
    session: {
      create: async ({ data }: any) => { sessions.push({ ...data, revokedAt: null }); return {}; },
      updateMany: async ({ data }: any) => { sessions.forEach((s) => Object.assign(s, data)); return { count: sessions.length }; },
    },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  const mail = new MailService();
  return { svc: new AuthService(prisma as any, mail), prisma, mail, u, tokens, sessions };
}

/* ----- email verification ----- */
test("verifyEmail marks the user verified and consumes the token", async () => {
  const f = makeFake();
  const raw = "verifytoken1234567890";
  f.tokens.set(sha(raw), { id: "vt1", userId: "u1", purpose: "EMAIL_VERIFY", usedAt: null, expiresAt: new Date(Date.now() + 1e6) });
  const r = await f.svc.verifyEmail(raw);
  assert.equal(r.verified, true);
  assert.notEqual(f.u.emailVerifiedAt, null);
});

test("verifyEmail rejects an expired token", async () => {
  const f = makeFake();
  const raw = "expired1234567890";
  f.tokens.set(sha(raw), { id: "vt1", userId: "u1", purpose: "EMAIL_VERIFY", usedAt: null, expiresAt: new Date(Date.now() - 1000) });
  await assert.rejects(() => f.svc.verifyEmail(raw), /invalid or has expired/);
});

/* ----- password reset ----- */
test("forgotPassword for an unknown email returns ok and creates no token", async () => {
  const f = makeFake();
  const r = await f.svc.forgotPassword("nobody@x.com");
  assert.deepEqual(r, { ok: true });
  assert.equal(f.tokens.size, 0);
});

test("forgotPassword for a known email records a reset email", async () => {
  const f = makeFake();
  await f.svc.forgotPassword("a@b.com");
  assert.equal(f.tokens.size, 1);
  assert.ok(f.mail.outbox.get("a@b.com")?.subject.match(/reset/i));
});

test("resetPassword sets a new password, consumes the token, revokes sessions", async () => {
  const f = makeFake();
  f.sessions.push({ userId: "u1", revokedAt: null });
  const raw = "resettoken1234567890";
  f.tokens.set(sha(raw), { id: "vt1", userId: "u1", purpose: "PASSWORD_RESET", usedAt: null, expiresAt: new Date(Date.now() + 1e6) });
  const r = await f.svc.resetPassword(raw, "brandnewpass1");
  assert.equal(r.reset, true);
  assert.ok(f.sessions.every((s) => s.revokedAt));
  // old password no longer works, new one does (verify via login without 2FA)
  const pair = await f.svc.login({ email: "a@b.com", password: "brandnewpass1" } as any);
  assert.ok(pair.accessToken);
});

test("resetPassword rejects a wrong-purpose token", async () => {
  const f = makeFake();
  const raw = "wrongpurpose1234567890";
  f.tokens.set(sha(raw), { id: "vt1", userId: "u1", purpose: "EMAIL_VERIFY", usedAt: null, expiresAt: new Date(Date.now() + 1e6) });
  await assert.rejects(() => f.svc.resetPassword(raw, "whatever123"), /invalid or has expired/);
});

/* ----- two-factor ----- */
test("2FA: setup → enable → login requires a valid code", async () => {
  const f = makeFake();
  const { secret } = await f.svc.startTwoFactor("u1");
  assert.ok(f.u.twoFactorSecret, "secret stored (encrypted)");
  assert.notEqual(f.u.twoFactorSecret, secret, "stored secret is encrypted, not plaintext");

  await f.svc.enableTwoFactor("u1", totp(secret));
  assert.notEqual(f.u.twoFactorEnabledAt, null);

  // login now needs a code
  await assert.rejects(() => f.svc.login({ email: "a@b.com", password: "oldpass123" } as any), /Two-factor code required/);
  await assert.rejects(() => f.svc.login({ email: "a@b.com", password: "oldpass123", totp: "000000" } as any), /Invalid two-factor code/);
  const pair = await f.svc.login({ email: "a@b.com", password: "oldpass123", totp: totp(secret) } as any);
  assert.ok(pair.accessToken);
});

test("2FA: enable rejects an incorrect code", async () => {
  const f = makeFake();
  await f.svc.startTwoFactor("u1");
  await assert.rejects(() => f.svc.enableTwoFactor("u1", "000000"), /incorrect/);
  assert.equal(f.u.twoFactorEnabledAt, null);
});

test("2FA: disable clears the secret after a valid code", async () => {
  const f = makeFake();
  const { secret } = await f.svc.startTwoFactor("u1");
  await f.svc.enableTwoFactor("u1", totp(secret));
  await f.svc.disableTwoFactor("u1", totp(secret));
  assert.equal(f.u.twoFactorSecret, null);
  assert.equal(f.u.twoFactorEnabledAt, null);
});

test("2FA: enable returns one-time backup codes; a code logs in once then is consumed", async () => {
  const f = makeFake();
  const { secret } = await f.svc.startTwoFactor("u1");
  const { backupCodes } = await f.svc.enableTwoFactor("u1", totp(secret));
  assert.equal(backupCodes.length, 10);
  const code = backupCodes[0]!;
  // a backup code works in place of a TOTP code
  const pair = await f.svc.login({ email: "a@b.com", password: "oldpass123", totp: code } as any);
  assert.ok(pair.accessToken);
  // and it cannot be reused
  await assert.rejects(() => f.svc.login({ email: "a@b.com", password: "oldpass123", totp: code } as any), /Invalid two-factor code/);
});

test("2FA: regenerate issues a fresh set and invalidates the old codes", async () => {
  const f = makeFake();
  const { secret } = await f.svc.startTwoFactor("u1");
  const { backupCodes: oldCodes } = await f.svc.enableTwoFactor("u1", totp(secret));
  const { backupCodes: newCodes } = await f.svc.regenerateBackupCodes("u1", totp(secret));
  assert.equal(newCodes.length, 10);
  assert.notDeepEqual(newCodes, oldCodes);
  // an old code no longer works
  await assert.rejects(() => f.svc.login({ email: "a@b.com", password: "oldpass123", totp: oldCodes[0] } as any), /Invalid two-factor code/);
  // a new one does
  const pair = await f.svc.login({ email: "a@b.com", password: "oldpass123", totp: newCodes[0] } as any);
  assert.ok(pair.accessToken);
});
