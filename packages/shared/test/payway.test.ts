import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { paywayHash, verifyPaywayHash, PAYWAY_PURCHASE_FIELDS } from "../src/payway";

const KEY = "test_api_key";
const payload = {
  req_time: "20241201000000", merchant_id: "ec123", tran_id: "t1", amount: "15.00",
  items: "", shipping: "", type: "purchase", payment_option: "", currency: "USD",
  return_url: "https://api/cb", continue_success_url: "https://app/ok",
};

test("paywayHash is a Base64 HMAC-SHA512 over the ordered field values", () => {
  const expected = createHmac("sha512", KEY)
    .update(PAYWAY_PURCHASE_FIELDS.map((k) => (payload as Record<string, string>)[k] ?? "").join(""))
    .digest("base64");
  assert.equal(paywayHash(KEY, payload, PAYWAY_PURCHASE_FIELDS), expected);
});

test("paywayHash is deterministic and changes with the amount", () => {
  const a = paywayHash(KEY, payload, PAYWAY_PURCHASE_FIELDS);
  const b = paywayHash(KEY, { ...payload, amount: "99.00" }, PAYWAY_PURCHASE_FIELDS);
  assert.equal(a, paywayHash(KEY, payload, PAYWAY_PURCHASE_FIELDS));
  assert.notEqual(a, b);
});

test("verifyPaywayHash accepts a correct hash and rejects a tampered one", () => {
  const fields = ["tran_id", "status"];
  const body = { tran_id: "t1", status: "0" };
  const good = paywayHash(KEY, body, fields);
  assert.equal(verifyPaywayHash(KEY, body, fields, good), true);
  assert.equal(verifyPaywayHash(KEY, { tran_id: "t1", status: "1" }, fields, good), false);
  assert.equal(verifyPaywayHash(KEY, body, fields, "not-the-hash"), false);
});
