/**
 * Publishing-eligibility checks (apps/api/src/social/eligibility.ts).
 * MOCKED: Graph API calls are injected fakes; no live Meta account is used.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { facebookPageEligibility, instagramEligibility, type MetaScopeView } from "../src/social/eligibility";

class GraphErr extends Error { constructor(m: string, readonly code: number) { super(m); } }

const ALL: MetaScopeView = {
  granted: ["instagram_basic", "instagram_content_publish", "pages_read_engagement", "pages_show_list", "pages_manage_posts"],
  granular: [{ scope: "instagram_content_publish", targetIds: ["IG1"] }],
  live: true,
};
const base = { igUserId: "IG1", igName: "@brand", pageId: "PAGE1", pageToken: "T", pageTasks: ["CREATE_CONTENT", "MANAGE"], accountActive: true, scopes: ALL };
const okDeps = {
  getPageInstagramAccount: async () => ({ id: "IG1", username: "brand" }),
  getPublishingLimit: async () => ({ quotaUsage: 3, config: { quota_total: 50, quota_duration: 86400 } }),
};
const byId = (e: { checks: { id: string; status: string; detail: string; fix?: string }[] }, id: string) => e.checks.find((c) => c.id === id)!;

test("Instagram: everything confirmed → can publish, with quota shown", async () => {
  const e = await instagramEligibility(base, okDeps);
  assert.equal(e.canPublish, true);
  for (const id of ["linked_page", "professional_account", "permissions", "page_task", "publishing_quota"]) assert.equal(byId(e, id).status, "pass", id);
  assert.match(byId(e, "publishing_quota").detail, /3 of 50 posts used in the last 24 h/);
});

test("Instagram: Page no longer linked → can't publish, explains how to relink", async () => {
  const e = await instagramEligibility(base, { ...okDeps, getPageInstagramAccount: async () => null });
  assert.equal(e.canPublish, false);
  assert.equal(byId(e, "linked_page").status, "fail");
  assert.match(byId(e, "linked_page").fix!, /link the Instagram account/);
  assert.equal(byId(e, "professional_account").status, "unknown");
});

test("Instagram: Page linked to a different account → fail naming it", async () => {
  const e = await instagramEligibility(base, { ...okDeps, getPageInstagramAccount: async () => ({ id: "IG2", username: "other" }) });
  assert.equal(byId(e, "linked_page").status, "fail");
  assert.match(byId(e, "linked_page").detail, /@other/);
});

test("Instagram: missing instagram_content_publish → fail with refresh-permissions fix", async () => {
  const e = await instagramEligibility({ ...base, scopes: { ...ALL, granted: ALL.granted.filter((s) => s !== "instagram_content_publish") } }, okDeps);
  assert.equal(e.canPublish, false);
  assert.match(byId(e, "permissions").detail, /instagram_content_publish/);
  assert.match(byId(e, "permissions").fix!, /Refresh permissions/);
});

test("Instagram: permission granted only for other accounts (granular target) → fail", async () => {
  const e = await instagramEligibility({ ...base, scopes: { ...ALL, granular: [{ scope: "instagram_content_publish", targetIds: ["IG9"] }] } }, okDeps);
  assert.equal(byId(e, "permissions").status, "fail");
  assert.match(byId(e, "permissions").detail, /other accounts/);
});

test("Instagram: Page task without CREATE_CONTENT → fail; no snapshot → unknown", async () => {
  const noTask = await instagramEligibility({ ...base, pageTasks: ["MODERATE"] }, okDeps);
  assert.equal(byId(noTask, "page_task").status, "fail");
  const unknown = await instagramEligibility({ ...base, pageTasks: null }, okDeps);
  assert.equal(byId(unknown, "page_task").status, "unknown");
  assert.equal(unknown.canPublish, null, "unconfirmed, not a guessed yes");
});

test("Instagram: daily publishing limit reached → fail; near limit → warn", async () => {
  const full = await instagramEligibility(base, { ...okDeps, getPublishingLimit: async () => ({ quotaUsage: 50, config: { quota_total: 50, quota_duration: 86400 } }) });
  assert.equal(byId(full, "publishing_quota").status, "fail");
  const near = await instagramEligibility(base, { ...okDeps, getPublishingLimit: async () => ({ quotaUsage: 45, config: { quota_total: 50, quota_duration: 86400 } }) });
  assert.equal(byId(near, "publishing_quota").status, "warn");
  assert.equal(near.canPublish, true);
});

test("Instagram: publishing-limit permission error → fail mentioning Business Manager ads_read", async () => {
  const e = await instagramEligibility(base, { ...okDeps, getPublishingLimit: async () => { throw new GraphErr("(#10) Application does not have permission", 10); } });
  assert.equal(byId(e, "publishing_quota").status, "fail");
  assert.match(byId(e, "publishing_quota").fix!, /ads_read/);
});

test("Instagram: expired token (190) → fail with reconnect", async () => {
  const dead = async () => { throw new GraphErr("Error validating access token", 190); };
  const e = await instagramEligibility(base, { getPageInstagramAccount: dead, getPublishingLimit: dead });
  assert.equal(byId(e, "linked_page").status, "fail");
  assert.match(byId(e, "linked_page").fix!, /Reconnect/);
});

test("Instagram: a transient error is 'unknown', never a pass", async () => {
  const e = await instagramEligibility(base, { ...okDeps, getPublishingLimit: async () => { throw new Error("socket hang up"); } });
  assert.equal(byId(e, "publishing_quota").status, "unknown");
  assert.equal(e.canPublish, null);
});

test("Instagram: inactive connection or no Page token → fail without calling Meta", async () => {
  let called = false;
  const spy = { getPageInstagramAccount: async () => { called = true; return null; }, getPublishingLimit: async () => { called = true; return { quotaUsage: 0 }; } };
  assert.equal((await instagramEligibility({ ...base, accountActive: false }, spy)).canPublish, false);
  assert.equal((await instagramEligibility({ ...base, pageToken: null }, spy)).canPublish, false);
  assert.equal(called, false);
});

test("Instagram: scopes from an old snapshot (not live) → warn, not pass", async () => {
  const e = await instagramEligibility({ ...base, scopes: { ...ALL, live: false } }, okDeps);
  assert.equal(byId(e, "permissions").status, "warn");
});

test("Facebook Page: token accepted + scopes + CREATE_CONTENT → can publish; rejected token → can't", async () => {
  const input = { pageId: "PAGE1", pageName: "My Page", pageToken: "T", pageTasks: ["CREATE_CONTENT"], accountActive: true, scopes: { ...ALL, granular: [] } };
  assert.equal((await facebookPageEligibility(input, { getPage: async () => ({ id: "PAGE1" }) })).canPublish, true);
  const bad = await facebookPageEligibility(input, { getPage: async () => { throw new GraphErr("Session has expired", 190); } });
  assert.equal(bad.canPublish, false);
  assert.equal(byId(bad, "page_token").status, "fail");
});
