import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Minimal dependency-free HS256 JWT (sign + verify). Enough for access tokens;
 * refresh tokens are opaque random strings stored hashed in the database.
 */

type Extra = Record<string, unknown>;
export type JwtClaims = { sub: string; iat: number; exp: number } & Extra;

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function signJwt(
  payload: { sub: string } & Extra,
  secret: string,
  expiresInSeconds: number,
): string {
  if (!secret) throw new Error("JWT secret is not set");
  const now = Math.floor(Date.now() / 1000);
  const body: JwtClaims = {
    ...payload,
    sub: payload.sub,
    iat: now,
    exp: now + expiresInSeconds,
  };
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify(body));
  const data = `${header}.${claims}`;
  const sig = createHmac("sha256", secret).update(data).digest("base64url");
  return `${data}.${sig}`;
}

export function verifyJwt(token: string, secret: string): JwtClaims {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed token");
  const [header, claims, sig] = parts as [string, string, string];
  const expected = createHmac("sha256", secret)
    .update(`${header}.${claims}`)
    .digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error("Invalid signature");
  }
  const payload = JSON.parse(
    Buffer.from(claims, "base64url").toString("utf8"),
  ) as JwtClaims;
  if (typeof payload.exp === "number" && payload.exp < Date.now() / 1000) {
    throw new Error("Token expired");
  }
  return payload;
}
