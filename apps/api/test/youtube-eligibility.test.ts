/**
 * YouTube channel eligibility (apps/api/src/social/eligibility.ts).
 * MOCKED: Google token/channel/video calls are injected fakes; no live Google account is used.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { youtubeEligibility, type YouTubeEligibilityDeps } from "../src/social/eligibility";

const UP = "https://www.googleapis.com/auth/youtube.upload";
const RO = "https://www.googleapis.com/auth/youtube.readonly";
const base = { channelId: "UC1", accountActive: true, hasRefreshToken: true, lastUpload: null };
const channel = { id: "UC1", title: "Brand", privacyStatus: "public", isLinked: true, longUploadsStatus: "allowed", madeForKids: false };
function deps(over: Partial<YouTubeEligibilityDeps> = {}): YouTubeEligibilityDeps {
  return {
    refresh: async () => ({ accessToken: "AT", scope: `${UP} ${RO}` }),
    getChannelStatus: async () => channel,
    getVideoStatuses: async () => new Map(),
    ...over,
  };
}
const byId = (e: { checks: { id: string; status: string }[] }, id: string) => e.checks.find((c) => c.id === id)?.status;

test("healthy channel with no uploads yet can publish; the informational check doesn't block", async () => {
  const e = await youtubeEligibility(base, deps());
  assert.equal(e.canPublish, true);
  assert.equal(byId(e, "upload_permission"), "pass");
  assert.equal(byId(e, "upload_visibility"), "unknown");
});

test("revoked refresh token fails with reconnect", async () => {
  const err = Object.assign(new Error("invalid_grant: Token has been expired or revoked."), { reason: "invalid_grant" });
  const e = await youtubeEligibility(base, deps({ refresh: async () => { throw err; } }));
  assert.equal(e.canPublish, false);
  assert.equal(byId(e, "connection"), "fail");
  assert.equal(e.checks.length, 1);
});

test("transient refresh failure is unknown, not a false failure", async () => {
  const e = await youtubeEligibility(base, deps({ refresh: async () => { throw new Error("socket hang up"); } }));
  assert.equal(e.canPublish, null);
});

test("missing youtube.upload scope fails", async () => {
  const e = await youtubeEligibility(base, deps({ refresh: async () => ({ accessToken: "AT", scope: RO }) }));
  assert.equal(e.canPublish, false);
  assert.equal(byId(e, "upload_permission"), "fail");
});

test("channel no longer managed by this Google account fails", async () => {
  const e = await youtubeEligibility(base, deps({ getChannelStatus: async () => null }));
  assert.equal(e.canPublish, false);
  assert.equal(byId(e, "channel"), "fail");
});

test("long uploads 'eligible' and a private channel warn but don't block", async () => {
  const e = await youtubeEligibility(base, deps({ getChannelStatus: async () => ({ ...channel, privacyStatus: "private", longUploadsStatus: "eligible" }) }));
  assert.equal(e.canPublish, true);
  assert.equal(byId(e, "long_uploads"), "warn");
  assert.equal(byId(e, "channel_privacy"), "warn");
});

test("last upload requested public but YouTube reports private → warning naming the audit", async () => {
  const e = await youtubeEligibility(
    { ...base, lastUpload: { videoId: "V1", requestedPrivacy: "public" } },
    deps({ getVideoStatuses: async () => new Map([["V1", { privacyStatus: "private", uploadStatus: "processed", failureReason: null, rejectionReason: null }]]) }),
  );
  const c = e.checks.find((x) => x.id === "upload_visibility")!;
  assert.equal(c.status, "warn");
  assert.match(c.fix ?? "", /audit/i);
  assert.equal(e.canPublish, true);
});

test("last upload matching requested privacy passes; requested private stays private without warning", async () => {
  const pub = await youtubeEligibility(
    { ...base, lastUpload: { videoId: "V1", requestedPrivacy: "public" } },
    deps({ getVideoStatuses: async () => new Map([["V1", { privacyStatus: "public", uploadStatus: "processed", failureReason: null, rejectionReason: null }]]) }),
  );
  assert.equal(byId(pub, "upload_visibility"), "pass");
  const priv = await youtubeEligibility(
    { ...base, lastUpload: { videoId: "V1", requestedPrivacy: "private" } },
    deps({ getVideoStatuses: async () => new Map([["V1", { privacyStatus: "private", uploadStatus: "processed", failureReason: null, rejectionReason: null }]]) }),
  );
  assert.equal(byId(priv, "upload_visibility"), "pass");
});

test("disconnected account short-circuits without provider calls", async () => {
  let called = false;
  const e = await youtubeEligibility({ ...base, accountActive: false }, deps({ refresh: async () => { called = true; return { accessToken: "x" }; } }));
  assert.equal(e.canPublish, false);
  assert.equal(called, false);
});
