import { test } from "node:test";
import assert from "node:assert/strict";
import { CAROUSEL_AD_CTAS, adsManagerUrl, carouselAdWarnings, currencyOffset, validateCarouselAdSpec, type CarouselAdSpec } from "../src/meta-ads";
import { SCOPE_CATALOG, requestedScopes } from "../src/oauth-scopes";

// Meta's documented AdCreativeLinkDataCallToAction `type` values we rely on.
const META_TYPES = new Set(["LEARN_MORE", "SHOP_NOW", "BUY_NOW", "ORDER_NOW", "SIGN_UP", "SUBSCRIBE", "APPLY_NOW", "BOOK_TRAVEL", "GET_OFFER", "GET_QUOTE", "CONTACT_US", "DOWNLOAD", "WATCH_MORE", "LISTEN_NOW", "DONATE_NOW", "BUY_TICKETS", "GET_SHOWTIMES", "PLAY_GAME", "NO_BUTTON"]);

const spec = (o: Partial<CarouselAdSpec> = {}): CarouselAdSpec => ({
  name: "Spring", primaryText: "New arrivals", link: "https://shop.example.com",
  cards: [
    { mediaAssetId: "a", headline: "Shoes", link: "https://shop.example.com/shoes", cta: "SHOP_NOW" },
    { mediaAssetId: "b", headline: "Bags", description: "Free delivery", link: "https://shop.example.com/bags", cta: "LEARN_MORE" },
  ],
  autoOrder: true, endCard: true, dailyBudget: 5, countries: ["KH"], ageMin: 18, ageMax: 65, ...o,
});

test("buttons: only Meta's documented call-to-action types, each with English and Khmer labels", () => {
  for (const c of CAROUSEL_AD_CTAS) {
    assert.ok(META_TYPES.has(c.type), c.type);
    assert.ok(c.label && c.labelKm, c.type);
  }
  assert.equal(new Set(CAROUSEL_AD_CTAS.map((c) => c.type)).size, CAROUSEL_AD_CTAS.length);
});

test("validation: a good spec passes; each rule reports a clear error", () => {
  assert.deepEqual(validateCarouselAdSpec(spec()), []);
  const errs = (o: Partial<CarouselAdSpec>) => validateCarouselAdSpec(spec(o)).join(" ");
  assert.match(errs({ cards: [spec().cards[0]!] }), /2–10 cards/);
  assert.match(errs({ cards: Array.from({ length: 11 }, () => spec().cards[0]!) }), /2–10 cards/);
  assert.match(errs({ link: "http://shop.example.com" }), /https/);
  assert.match(errs({ link: "https://user:pw@shop.example.com" }), /https/);
  assert.match(errs({ cards: [{ ...spec().cards[0]!, cta: "CALL_NOW" }, spec().cards[1]!] }), /Card 1: choose a button/);
  assert.match(errs({ cards: [{ ...spec().cards[0]!, headline: " " }, spec().cards[1]!] }), /Card 1: add a headline/);
  assert.match(errs({ dailyBudget: 0 }), /budget/);
  assert.match(errs({ countries: ["Cambodia"] }), /country/);
  assert.match(errs({ ageMin: 30, ageMax: 20 }), /Age/);
  assert.match(errs({ primaryText: "" }), /primary text/);
});

test("warnings for text Meta truncates (not errors)", () => {
  const w = carouselAdWarnings(spec({ primaryText: "x".repeat(130), cards: [{ ...spec().cards[0]!, headline: "h".repeat(41) }, { ...spec().cards[1]!, description: "d".repeat(21) }] }));
  assert.equal(w.length, 3, w.join(" | "));
  assert.deepEqual(carouselAdWarnings(spec()), []);
});

test("currency offsets and the Ads Manager link", () => {
  assert.equal(currencyOffset("USD"), 100);
  assert.equal(currencyOffset("khr"), 100);
  assert.equal(currencyOffset("JPY"), 1);
  assert.equal(currencyOffset("VND"), 1);
  const u = new URL(adsManagerUrl("act_123", "456"));
  assert.equal(u.hostname, "adsmanager.facebook.com");
  assert.equal(u.searchParams.get("act"), "123");
  assert.equal(u.searchParams.get("selected_ad_ids"), "456");
});

test("ads_management is an optional Meta scope, requested only when an admin enables it", () => {
  assert.equal(SCOPE_CATALOG.META.find((s) => s.scope === "ads_management")?.required, false);
  assert.ok(!requestedScopes("META", "").includes("ads_management"));
  assert.ok(requestedScopes("META", "ads_management pages_manage_engagement").includes("ads_management"));
});

test("page post mode: Follow / Like Page / No button only; no budget or audience needed", async () => {
  const { PAGE_POST_CTAS } = await import("../src/meta-ads");
  assert.deepEqual(PAGE_POST_CTAS.map((c) => c.type), ["FOLLOW_PAGE", "LIKE_PAGE", "NO_BUTTON"]);
  const pp = spec({ mode: "page_post", name: "", dailyBudget: 0, countries: [], ageMin: 0, ageMax: 0,
    cards: [{ ...spec().cards[0]!, cta: "LIKE_PAGE" }, { ...spec().cards[1]!, cta: "NO_BUTTON" }] });
  assert.deepEqual(validateCarouselAdSpec(pp), []);
  const wrong = spec({ mode: "page_post", cards: [{ ...spec().cards[0]!, cta: "SHOP_NOW" }, spec().cards[1]!] });
  assert.match(validateCarouselAdSpec(wrong).join(" "), /Card 1: choose a button \(Follow, Like Page or No button\)/);
  assert.match(validateCarouselAdSpec(spec({ cards: [{ ...spec().cards[0]!, cta: "LIKE_PAGE" }, spec().cards[1]!] })).join(" "), /Card 1: choose a button/, "ads keep the website buttons");
});
