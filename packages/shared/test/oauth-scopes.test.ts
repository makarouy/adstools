import { test } from "node:test";
import assert from "node:assert/strict";
import { approvedOptionalScopes, requestedScopes, scopeProviderFor, SCOPE_CATALOG } from "../src/oauth-scopes";
import { getLoginUrl as fbLogin, FACEBOOK_SCOPES } from "../src/providers/facebook";
import { getLoginUrl as ytLogin } from "../src/providers/youtube";
import { getLoginUrl as ttLogin } from "../src/providers/tiktok";

test("default Meta request equals the previous fixed scope list (backward compatible)", () => {
  assert.deepEqual([...requestedScopes("META", "")].sort(), [...FACEBOOK_SCOPES].sort());
});

test("optional scopes: only catalog names are accepted; 'none' drops all optional", () => {
  assert.deepEqual(approvedOptionalScopes("META", "ads_read, made_up_scope ,pages_manage_engagement"), ["ads_read", "pages_manage_engagement"]);
  assert.deepEqual(approvedOptionalScopes("META", "none"), []);
  assert.deepEqual(approvedOptionalScopes("TIKTOK", "video.list"), ["video.list"]);
  // a required scope listed as "optional" is not duplicated or reinterpreted
  assert.deepEqual(approvedOptionalScopes("META", "pages_manage_posts"), []);
});

test("required scopes are always requested, even with optional set to none", () => {
  const req = requestedScopes("META", "none");
  for (const s of SCOPE_CATALOG.META.filter((x) => x.required)) assert.ok(req.includes(s.scope), s.scope);
  assert.ok(!req.includes("business_management"));
});

test("account provider → scope provider", () => {
  assert.equal(scopeProviderFor("FACEBOOK"), "META");
  assert.equal(scopeProviderFor("INSTAGRAM"), "META");
  assert.equal(scopeProviderFor("YOUTUBE"), "YOUTUBE");
  assert.equal(scopeProviderFor("TIKTOK"), "TIKTOK");
  assert.equal(scopeProviderFor("X"), null);
});

test("Meta login URL: re-consent adds auth_type=rerequest and the exact scope list", () => {
  const u = new URL(fbLogin({ appId: "1", redirectUri: "https://x/cb", state: "s", scopes: ["pages_show_list", "ads_read"], rerequest: true }));
  assert.equal(u.searchParams.get("auth_type"), "rerequest");
  assert.equal(u.searchParams.get("scope"), "pages_show_list,ads_read");
  const plain = new URL(fbLogin({ appId: "1", redirectUri: "https://x/cb", state: "s" }));
  assert.equal(plain.searchParams.get("auth_type"), null);
});

test("Google login URL keeps incremental consent and uses the given scopes", () => {
  const u = new URL(ytLogin({ clientId: "c", redirectUri: "https://x/cb", state: "s", scopes: ["a", "b"] }));
  assert.equal(u.searchParams.get("scope"), "a b");
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.equal(u.searchParams.get("include_granted_scopes"), "true");
  assert.equal(u.searchParams.get("access_type"), "offline");
});

test("TikTok login URL uses the given scopes", () => {
  const u = new URL(ttLogin({ clientKey: "k", redirectUri: "https://x/cb", state: "s", scopes: ["user.info.basic", "video.publish", "video.list"] }));
  assert.equal(u.searchParams.get("scope"), "user.info.basic,video.publish,video.list");
});
