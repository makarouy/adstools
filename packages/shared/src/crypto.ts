import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

/**
 * Authenticated encryption for provider tokens at rest (AES-256-GCM).
 *
 * The key comes from TOKEN_ENCRYPTION_KEY and must be 32 bytes, supplied as
 * 64 hex characters or 44 base64 characters. Never log plaintext tokens or the
 * key. Ciphertext is stored as "v1:<iv>:<tag>:<data>", all base64url.
 */

const SCHEME = "v1";

function normalizeKey(raw: string | undefined): Buffer {
  if (!raw) {
    throw new Error("TOKEN_ENCRYPTION_KEY is not set");
  }
  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    key = Buffer.from(raw, "hex");
  } else {
    try {
      key = Buffer.from(raw, "base64");
    } catch {
      key = Buffer.alloc(0);
    }
  }
  if (key.length !== 32) {
    throw new Error(
      "TOKEN_ENCRYPTION_KEY must decode to 32 bytes (64 hex or base64 chars)",
    );
  }
  return key;
}

export function encryptSecret(plaintext: string, keyRaw?: string): string {
  const key = normalizeKey(keyRaw ?? process.env.TOKEN_ENCRYPTION_KEY);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    SCHEME,
    iv.toString("base64url"),
    tag.toString("base64url"),
    data.toString("base64url"),
  ].join(":");
}

export function decryptSecret(ciphertext: string, keyRaw?: string): string {
  const key = normalizeKey(keyRaw ?? process.env.TOKEN_ENCRYPTION_KEY);
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== SCHEME) {
    throw new Error("Malformed ciphertext");
  }
  const iv = Buffer.from(parts[1]!, "base64url");
  const tag = Buffer.from(parts[2]!, "base64url");
  const data = Buffer.from(parts[3]!, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    "utf8",
  );
}

/** Hash a password with scrypt. Returns "scrypt:<salt>:<hash>" (base64url). */
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64);
  return `scrypt:${salt.toString("base64url")}:${derived.toString("base64url")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const salt = Buffer.from(parts[1]!, "base64url");
  const expected = Buffer.from(parts[2]!, "base64url");
  const derived = scryptSync(password, salt, expected.length);
  return (
    expected.length === derived.length && timingSafeEqual(expected, derived)
  );
}

/** Opaque random token (for refresh/session tokens), base64url. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}
