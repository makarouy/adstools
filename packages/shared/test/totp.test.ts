import { test } from "node:test";
import assert from "node:assert/strict";
import {
  base32Encode, base32Decode, generateTotpSecret, hotp, totp, verifyTotp, otpauthUrl,
} from "../src/totp";

// RFC 4226 test key "12345678901234567890" (ASCII) in Base32.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890", "ascii"));

test("base32 round-trips arbitrary bytes", () => {
  const b = Buffer.from([0, 1, 2, 253, 254, 255, 42, 100]);
  assert.deepEqual(base32Decode(base32Encode(b)), b);
});

test("HOTP matches RFC 4226 Appendix D vectors (6 digits)", () => {
  const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
  expected.forEach((want, counter) => assert.equal(hotp(RFC_SECRET, counter), want));
});

test("TOTP matches RFC 6238 vector at T=59s (SHA1, 6 digits)", () => {
  assert.equal(totp(RFC_SECRET, { now: 59_000 }), "287082");
});

test("verifyTotp accepts the current code and rejects a wrong one", () => {
  const now = 59_000;
  assert.equal(verifyTotp(RFC_SECRET, "287082", { now }), true);
  assert.equal(verifyTotp(RFC_SECRET, "000000", { now }), false);
  assert.equal(verifyTotp(RFC_SECRET, "28708", { now }), false); // wrong length
  assert.equal(verifyTotp(RFC_SECRET, "abcdef", { now }), false); // non-numeric
});

test("verifyTotp honours the ± window but not beyond it", () => {
  const now = 59_000;
  const prevStep = totp(RFC_SECRET, { now: now - 30_000 });
  const nextStep = totp(RFC_SECRET, { now: now + 30_000 });
  const farFuture = totp(RFC_SECRET, { now: now + 120_000 });
  assert.equal(verifyTotp(RFC_SECRET, prevStep, { now, window: 1 }), true);
  assert.equal(verifyTotp(RFC_SECRET, nextStep, { now, window: 1 }), true);
  assert.equal(verifyTotp(RFC_SECRET, farFuture, { now, window: 1 }), false);
});

test("generateTotpSecret is decodable Base32 of the requested size", () => {
  const s = generateTotpSecret(20);
  assert.equal(base32Decode(s).length, 20);
  assert.match(s, /^[A-Z2-7]+$/);
});

test("otpauthUrl carries secret, issuer and label", () => {
  const u = otpauthUrl({ secret: "ABC234", account: "a@b.com", issuer: "adstools" });
  assert.match(u, /^otpauth:\/\/totp\/adstools:a%40b\.com\?/);
  assert.match(u, /secret=ABC234/);
  assert.match(u, /issuer=adstools/);
});
