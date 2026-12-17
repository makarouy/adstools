/**
 * Dependency-free TOTP (RFC 6238) + HOTP (RFC 4226) for two-factor auth, using
 * only node:crypto. Secrets are Base32 (RFC 4648, no padding) as authenticator
 * apps expect. No third-party libraries.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** Encode bytes to RFC 4648 Base32 (no padding). */
export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** Decode an RFC 4648 Base32 string (padding/casing/spaces tolerated). */
export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/g, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error("Invalid Base32 character in TOTP secret");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Generate a new Base32 secret (default 20 random bytes = 160 bits). */
export function generateTotpSecret(bytes = 20): string {
  return base32Encode(randomBytes(bytes));
}

/** HOTP value for a counter (RFC 4226 dynamic truncation). */
export function hotp(secretBase32: string, counter: number, digits = 6): string {
  const key = base32Decode(secretBase32);
  const buf = Buffer.alloc(8);
  // 64-bit big-endian counter (safe for the TOTP horizon).
  buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const bin =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return (bin % 10 ** digits).toString().padStart(digits, "0");
}

export interface TotpOptions {
  step?: number; // seconds per code (default 30)
  digits?: number; // code length (default 6)
  window?: number; // ± steps of tolerance (default 1)
  now?: number; // override current time (ms) for tests
}

/** The current TOTP code for a secret. */
export function totp(secretBase32: string, opts: TotpOptions = {}): string {
  const step = opts.step ?? 30;
  const now = opts.now ?? Date.now();
  const counter = Math.floor(now / 1000 / step);
  return hotp(secretBase32, counter, opts.digits ?? 6);
}

/** Verify a user-supplied code against a secret, within ± window steps. */
export function verifyTotp(secretBase32: string, code: string, opts: TotpOptions = {}): boolean {
  const step = opts.step ?? 30;
  const digits = opts.digits ?? 6;
  const window = opts.window ?? 1;
  const now = opts.now ?? Date.now();
  const trimmed = (code ?? "").replace(/\s+/g, "");
  if (!/^\d+$/.test(trimmed) || trimmed.length !== digits) return false;
  const counter = Math.floor(now / 1000 / step);
  for (let w = -window; w <= window; w++) {
    const expected = hotp(secretBase32, counter + w, digits);
    // constant-time compare of equal-length numeric strings
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(trimmed))) return true;
  }
  return false;
}

/** otpauth:// URL for QR provisioning in an authenticator app. */
export function otpauthUrl(opts: { secret: string; account: string; issuer: string }): string {
  // Keep the issuer:account colon literal (otpauth convention); encode the parts.
  const label = `${encodeURIComponent(opts.issuer)}:${encodeURIComponent(opts.account)}`;
  const p = new URLSearchParams({
    secret: opts.secret,
    issuer: opts.issuer,
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${label}?${p.toString()}`;
}
