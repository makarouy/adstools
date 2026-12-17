import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PUBLISHING_CAPABILITIES,
  resolvePublishingFormat,
  validateFormatCapability,
} from "../src/publishing-capabilities";

test("resolves legacy carousel payloads without changing persisted kind", () => {
  assert.equal(resolvePublishingFormat({ kind: "carousel", mediaCount: 3 }), "media_carousel");
  assert.equal(resolvePublishingFormat({ kind: "carousel", cardCount: 3 }), "link_carousel");
  assert.equal(resolvePublishingFormat({ kind: "video" }), "video");
});

test("rejects image assets for video-only publishing formats", () => {
  assert.equal(validateFormatCapability("FACEBOOK", "video", ["image"]).ok, false);
  assert.equal(validateFormatCapability("YOUTUBE", "video", ["video"]).ok, true);
  assert.equal(validateFormatCapability("TIKTOK", "video", ["video"]).ok, true);
});

test("rejects formats that have no adapter for a platform", () => {
  assert.equal(validateFormatCapability("FACEBOOK", "link_carousel", []).ok, true);
  assert.equal(validateFormatCapability("INSTAGRAM", "link_carousel", []).ok, false);
  assert.equal(validateFormatCapability("YOUTUBE", "photos", ["image"]).ok, false);
});

test("exposes the current scheduling implementation per platform", () => {
  assert.equal(PUBLISHING_CAPABILITIES.FACEBOOK.scheduling, "NATIVE");
  assert.equal(PUBLISHING_CAPABILITIES.YOUTUBE.scheduling, "NATIVE");
  assert.equal(PUBLISHING_CAPABILITIES.INSTAGRAM.scheduling, "WORKER_DELAYED");
  assert.equal(PUBLISHING_CAPABILITIES.TIKTOK.scheduling, "WORKER_DELAYED");
});

test("Facebook organic video + image carousel is reported as unsupported with its status code", () => {
  const r = validateFormatCapability("FACEBOOK", "media_carousel", ["video", "image"]);
  assert.equal(r.ok, false);
  assert.equal(r.code, "FACEBOOK_ORGANIC_MIXED_MEDIA_CAROUSEL_UNSUPPORTED");
  assert.match(r.errors[0]!, /organic Page post that swipes between a video and a photo/);
  assert.equal(validateFormatCapability("FACEBOOK", "media_carousel", ["image", "image"]).ok, true, "photo carousel still allowed");
  assert.equal(validateFormatCapability("INSTAGRAM", "media_carousel", ["video", "image"]).ok, true, "Instagram mixed carousel unaffected");
});

test("retry is allowed only for a Page whose publish failed cleanly", async () => {
  const { canRetryTarget, PUBLISH_STARTED_PHASES } = await import("../src/scheduling");
  const base = { targetStatus: "FAILED", jobStatus: "FAILED", phase: null, providerPostId: null };
  assert.equal(canRetryTarget(base), true);
  for (const phase of PUBLISH_STARTED_PHASES) assert.equal(canRetryTarget({ ...base, phase }), false, `phase ${phase} may already be on Facebook`);
  assert.equal(canRetryTarget({ ...base, providerPostId: "123_456" }), false, "already has a Facebook post id");
  assert.equal(canRetryTarget({ ...base, jobStatus: "NEEDS_RECONCILIATION" }), false);
  assert.equal(canRetryTarget({ ...base, targetStatus: "PUBLISHED", jobStatus: "SUCCEEDED" }), false);
  assert.equal(canRetryTarget({ ...base, phase: "container_building" }), true, "nothing was sent yet");
});
