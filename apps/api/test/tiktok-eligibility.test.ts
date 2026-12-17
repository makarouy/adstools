/**
 * TikTok account eligibility (apps/api/src/social/eligibility.ts).
 * MOCKED: TikTok token and creator_info calls are injected fakes; no live TikTok account is used.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { tiktokEligibility, type TikTokEligibilityDeps } from "../src/social/eligibility";

const PRIVATE = ["FOLLOWER_OF_CREATOR", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"];
const PUBLIC = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"];
const info = (opts: string[]) => ({ username: "brand", nickname: "Brand", privacyLevelOptions: opts, commentDisabled: false, duetDisabled: true, stitchDisabled: false, maxVideoPostDurationSec: 600 });
class TTErr extends Error { constructor(readonly code: string) { super(code); } }
function deps(over: Partial<TikTokEligibilityDeps> = {}): TikTokEligibilityDeps {
  return { refresh: async () => ({ accessToken: "AT", scope: "user.info.basic,video.publish" }), queryCreatorPostingInfo: async () => info(PRIVATE), ...over };
}
const base = { accountActive: true, hasRefreshToken: true, appAudited: false, lastUnauditedRejection: false };
const get = (e: { checks: { id: string; status: string; blocking?: boolean; fix?: string }[] }, id: string) => e.checks.find((c) => c.id === id);

test("unaudited app + private account: can publish (privately), with a non-blocking audit warning", async () => {
  const e = await tiktokEligibility(base, deps());
  assert.equal(e.canPublish, true);
  assert.equal(get(e, "app_audit")?.status, "warn");
  assert.equal(get(e, "app_audit")?.blocking, false);
  assert.equal(get(e, "max_duration")?.status, "pass");
  assert.equal(get(e, "interactions")?.status, "warn");
});

test("unaudited app + public account: blocked, fix says make it private or complete the audit — no workaround", async () => {
  const e = await tiktokEligibility(base, deps({ queryCreatorPostingInfo: async () => info(PUBLIC) }));
  assert.equal(e.canPublish, false);
  const c = get(e, "app_audit")!;
  assert.equal(c.status, "fail");
  assert.match(c.fix ?? "", /private/);
  assert.match(c.fix ?? "", /audit/);
});

test("audited app + public account passes", async () => {
  const e = await tiktokEligibility({ ...base, appAudited: true }, deps({ queryCreatorPostingInfo: async () => info(PUBLIC) }));
  assert.equal(e.canPublish, true);
  assert.equal(get(e, "app_audit")?.status, "pass");
});

test("audited setting contradicted by TikTok's last rejection is flagged", async () => {
  const e = await tiktokEligibility({ ...base, appAudited: true, lastUnauditedRejection: true }, deps());
  assert.equal(get(e, "app_audit")?.status, "warn");
});

test("missing video.publish scope fails", async () => {
  const e = await tiktokEligibility(base, deps({ refresh: async () => ({ accessToken: "AT", scope: "user.info.basic" }) }));
  assert.equal(e.canPublish, false);
  assert.equal(get(e, "permissions")?.status, "fail");
});

test("creator_info restriction codes map to the documented meaning", async () => {
  const banned = await tiktokEligibility(base, deps({ queryCreatorPostingInfo: async () => { throw new TTErr("spam_risk_user_banned_from_posting"); } }));
  assert.equal(banned.canPublish, false);
  const capped = await tiktokEligibility(base, deps({ queryCreatorPostingInfo: async () => { throw new TTErr("reached_active_user_cap"); } }));
  assert.equal(get(capped, "creator")?.status, "warn");
  assert.match(get(capped, "creator")?.fix ?? "", /5 posting users/);
  const flaky = await tiktokEligibility(base, deps({ queryCreatorPostingInfo: async () => { throw new TTErr("internal_error"); } }));
  assert.equal(flaky.canPublish, null);
});

test("revoked refresh token fails; disconnected account makes no calls", async () => {
  const e = await tiktokEligibility(base, deps({ refresh: async () => { throw Object.assign(new Error("invalid_grant"), { code: "invalid_grant" }); } }));
  assert.equal(get(e, "connection")?.status, "fail");
  let called = false;
  const d = await tiktokEligibility({ ...base, accountActive: false }, deps({ refresh: async () => { called = true; return { accessToken: "x" }; } }));
  assert.equal(d.canPublish, false);
  assert.equal(called, false);
});
