import { test } from "node:test";
import assert from "node:assert/strict";
import { validateCarousel, PLATFORM_CAROUSEL } from "../src/carousel";

const imgs = (n: number) => Array.from({ length: n }, () => ({ type: "image" as const }));
const vids = (n: number) => Array.from({ length: n }, () => ({ type: "video" as const }));

test("facebook: 2-10 images ok, video rejected", () => {
  assert.equal(validateCarousel("facebook", imgs(3)).ok, true);
  assert.equal(validateCarousel("facebook", imgs(1)).ok, false); // too few
  assert.equal(validateCarousel("facebook", imgs(11)).ok, false); // too many
  const v = validateCarousel("facebook", [{ type: "image" }, { type: "video" }]);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((e) => /no organic video carousel/i.test(e)));
});

test("instagram: mixed image+video allowed up to 10", () => {
  assert.equal(validateCarousel("instagram", [{ type: "image" }, { type: "video" }]).ok, true);
  assert.equal(validateCarousel("instagram", [...imgs(5), ...vids(5)]).ok, true);
  assert.equal(validateCarousel("instagram", imgs(11)).ok, false);
});

test("tiktok: images only, up to 35", () => {
  assert.equal(validateCarousel("tiktok", imgs(10)).ok, true);
  assert.equal(validateCarousel("tiktok", vids(2)).ok, false);
});

test("youtube: no carousel", () => {
  const v = validateCarousel("youtube", imgs(3));
  assert.equal(v.ok, false);
  assert.ok(v.errors[0]!.includes("does not support"));
});

test("x: up to 4 images", () => {
  assert.equal(validateCarousel("x", imgs(4)).ok, true);
  assert.equal(validateCarousel("x", imgs(5)).ok, false);
});

test("capabilities table is self-consistent", () => {
  for (const cap of Object.values(PLATFORM_CAROUSEL)) {
    if (cap.mixed) assert.ok(cap.image && cap.video, "mixed implies image+video");
  }
});
