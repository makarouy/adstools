/**
 * ABA PayWay request hashing. PayWay authenticates each request with an
 * HMAC-SHA512 over an ordered concatenation of field values, Base64-encoded,
 * keyed by the merchant's API key. The exact field order is defined by the
 * merchant's PayWay API version — pass it explicitly so this stays correct as
 * that contract changes. Dependency-free (node:crypto).
 */
import { createHmac } from "node:crypto";

/** Concatenate the given fields in order (undefined → "") and HMAC-SHA512 → Base64. */
export function paywayHash(
  apiKey: string,
  payload: Record<string, string | number | undefined>,
  fieldOrder: string[],
): string {
  const data = fieldOrder.map((k) => (payload[k] ?? "").toString()).join("");
  return createHmac("sha512", apiKey).update(data).digest("base64");
}

/** Verify a PayWay pushback/callback hash in constant-ish time. */
export function verifyPaywayHash(
  apiKey: string,
  payload: Record<string, string | number | undefined>,
  fieldOrder: string[],
  provided: string,
): boolean {
  const expected = paywayHash(apiKey, payload, fieldOrder);
  if (expected.length !== provided.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  return diff === 0;
}

/** Field order for a PayWay "create transaction" (purchase) request. Adjust to
 * match your PayWay API version; this covers the commonly required fields. */
export const PAYWAY_PURCHASE_FIELDS = [
  "req_time", "merchant_id", "tran_id", "amount", "items", "shipping",
  "type", "payment_option", "currency", "return_url", "continue_success_url",
];
