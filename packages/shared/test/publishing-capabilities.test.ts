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
