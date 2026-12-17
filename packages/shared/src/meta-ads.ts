/**
 * Facebook carousel ads (Marketing API): call-to-action buttons, limits and
 * validation shared by the API, the worker and the web editor.
 *
 * Buttons are Meta's `call_to_action.type` values for link/video ads
 * (AdCreativeLinkDataCallToAction). Meta accepts a subset per campaign
 * objective; adstools creates Traffic campaigns (OUTCOME_TRAFFIC) that send
 * people to a website, so only buttons that open a website link are offered.
 * Meta still validates each one when the ad is created.
 */
export interface CtaOption {
  type: string;
  label: string; // what the button says in the ad (English UI text)
  labelKm: string;
}

export const CAROUSEL_AD_CTAS: CtaOption[] = [
  { type: "LEARN_MORE", label: "Learn more", labelKm: "ស្វែងយល់បន្ថែម" },
  { type: "SHOP_NOW", label: "Shop now", labelKm: "ទិញឥឡូវនេះ" },
  { type: "BUY_NOW", label: "Buy now", labelKm: "ទិញភ្លាម" },
  { type: "ORDER_NOW", label: "Order now", labelKm: "កុម្ម៉ង់ឥឡូវនេះ" },
  { type: "SIGN_UP", label: "Sign up", labelKm: "ចុះឈ្មោះ" },
  { type: "SUBSCRIBE", label: "Subscribe", labelKm: "ជាវ" },
  { type: "APPLY_NOW", label: "Apply now", labelKm: "ដាក់ពាក្យឥឡូវនេះ" },
  { type: "BOOK_TRAVEL", label: "Book now", labelKm: "កក់ឥឡូវនេះ" },
  { type: "GET_OFFER", label: "Get offer", labelKm: "ទទួលការផ្តល់ជូន" },
  { type: "GET_QUOTE", label: "Get quote", labelKm: "ស្នើតម្លៃ" },
  { type: "CONTACT_US", label: "Contact us", labelKm: "ទាក់ទងមកយើង" },
  { type: "DOWNLOAD", label: "Download", labelKm: "ទាញយក" },
  { type: "WATCH_MORE", label: "Watch more", labelKm: "មើលបន្ថែម" },
  { type: "LISTEN_NOW", label: "Listen now", labelKm: "ស្តាប់ឥឡូវនេះ" },
  { type: "DONATE_NOW", label: "Donate now", labelKm: "បរិច្ចាគឥឡូវនេះ" },
  { type: "BUY_TICKETS", label: "Buy tickets", labelKm: "ទិញសំបុត្រ" },
  { type: "GET_SHOWTIMES", label: "Get showtimes", labelKm: "មើលម៉ោងបញ្ចាំង" },
  { type: "PLAY_GAME", label: "Play game", labelKm: "លេងហ្គេម" },
  { type: "NO_BUTTON", label: "No button", labelKm: "គ្មានប៊ូតុង" },
];
export const CTA_TYPES = new Set(CAROUSEL_AD_CTAS.map((c) => c.type));

/**
 * Buttons for a carousel published to the Page (no ad runs). Both point at the
 * posting Page itself, so a tap follows / likes that Page; nothing else is linked.
 */
export const PAGE_POST_CTAS: CtaOption[] = [
  { type: "FOLLOW_PAGE", label: "Follow", labelKm: "តាមដានផេក" },
  { type: "LIKE_PAGE", label: "Like Page", labelKm: "ចូលចិត្តផេក" },
  { type: "NO_BUTTON", label: "No button", labelKm: "គ្មានប៊ូតុង" },
];
export const PAGE_POST_CTA_TYPES = new Set(PAGE_POST_CTAS.map((c) => c.type));
export type CarouselMode = "ad" | "page_post";
export const ctaLabel = (type: string) => CAROUSEL_AD_CTAS.find((c) => c.type === type)?.label ?? type;

/** Meta's carousel limits. Text limits: hard caps here; Meta truncates past the recommended length. */
export const CAROUSEL_AD_LIMITS = {
  minCards: 2,
  maxCards: 10,
  headlineMax: 255,
  headlineRecommended: 40,
  descriptionMax: 255,
  descriptionRecommended: 20,
  primaryTextMax: 2_000,
  primaryTextRecommended: 125,
} as const;

/** Minor-unit factor for budgets in an ad account's currency (Meta "offset"). */
const OFFSET_1 = new Set(["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"]);
export function currencyOffset(currency: string): number {
  return OFFSET_1.has(currency.toUpperCase()) ? 1 : 100;
}

export interface CarouselAdCardSpec {
  mediaAssetId: string;
  headline: string;
  description?: string;
  link: string;
  cta: string;
}

export interface CarouselAdSpec {
  /** "ad": a PAUSED campaign/ad set/ad. "page_post": the carousel is published to the Page; no ad is created. */
  mode?: CarouselMode;
  name: string;
  primaryText: string;
  /** The ad's main link: the "See more" end card and the default for cards. */
  link: string;
  cards: CarouselAdCardSpec[];
  /** Let Meta show the best-performing cards first. */
  autoOrder: boolean;
  /** Add the "See more at <site>" end card with the Page's profile picture. */
  endCard: boolean;
  /** Daily budget in the ad account's currency (major units, e.g. 5.00). */
  dailyBudget: number;
  countries: string[]; // ISO-3166 alpha-2
  ageMin: number;
  ageMax: number;
}

const isHttpsUrl = (s: string) => {
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !!u.hostname && !u.username && !u.password && u.hostname.includes(".");
  } catch {
    return false;
  }
};

/** Errors that stop the ad from being created (empty list = valid). */
export function validateCarouselAdSpec(s: CarouselAdSpec): string[] {
  const L = CAROUSEL_AD_LIMITS;
  const pagePost = s.mode === "page_post";
  const e: string[] = [];
  if (!pagePost && !s.name?.trim()) e.push("Give the ad a name.");
  if (!s.primaryText?.trim()) e.push(pagePost ? "Write the post text (shown above the cards)." : "Write the primary text (shown above the cards).");
  if ((s.primaryText ?? "").length > L.primaryTextMax) e.push(`Primary text is longer than ${L.primaryTextMax} characters.`);
  if (!isHttpsUrl(s.link ?? "")) e.push("The website link must be a full https:// address.");
  const n = s.cards?.length ?? 0;
  if (n < L.minCards || n > L.maxCards) e.push(`A carousel needs ${L.minCards}–${L.maxCards} cards (now ${n}).`);
  (s.cards ?? []).forEach((c, i) => {
    const at = `Card ${i + 1}`;
    if (!c.mediaAssetId) e.push(`${at}: add an image or a video.`);
    if (!c.headline?.trim()) e.push(`${at}: add a headline.`);
    if ((c.headline ?? "").length > L.headlineMax) e.push(`${at}: the headline is longer than ${L.headlineMax} characters.`);
    if ((c.description ?? "").length > L.descriptionMax) e.push(`${at}: the description is longer than ${L.descriptionMax} characters.`);
    if (!isHttpsUrl(c.link ?? "")) e.push(`${at}: the link must be a full https:// address.`);
    if (!(pagePost ? PAGE_POST_CTA_TYPES : CTA_TYPES).has(c.cta)) e.push(`${at}: choose a button${pagePost ? " (Follow, Like Page or No button)" : ""}.`);
  });
  if (!pagePost) {
    if (!(s.dailyBudget > 0)) e.push("Set a daily budget above 0.");
    if (!s.countries?.length || s.countries.some((c) => !/^[A-Z]{2}$/.test(c))) e.push("Choose at least one country (2-letter code such as KH).");
    if (!(s.ageMin >= 18 && s.ageMax <= 65 && s.ageMin <= s.ageMax)) e.push("Age must be between 18 and 65, minimum not above maximum.");
  }
  return e;
}

/** Soft warnings: Meta shows these texts truncated on most placements. */
export function carouselAdWarnings(s: CarouselAdSpec): string[] {
  const L = CAROUSEL_AD_LIMITS;
  const w: string[] = [];
  if ((s.primaryText ?? "").length > L.primaryTextRecommended) w.push(`Primary text over ${L.primaryTextRecommended} characters is cut off with "See more".`);
  (s.cards ?? []).forEach((c, i) => {
    if ((c.headline ?? "").length > L.headlineRecommended) w.push(`Card ${i + 1}: headlines over ${L.headlineRecommended} characters may be cut off.`);
    if ((c.description ?? "").length > L.descriptionRecommended) w.push(`Card ${i + 1}: descriptions over ${L.descriptionRecommended} characters may be hidden on mobile.`);
  });
  return w;
}

/** Ads Manager link to the created (paused) ad. */
export function adsManagerUrl(adAccountId: string, adId?: string | null): string {
  const act = adAccountId.replace(/^act_/, "");
  const u = new URL("https://adsmanager.facebook.com/adsmanager/manage/ads");
  u.searchParams.set("act", act);
  if (adId) u.searchParams.set("selected_ad_ids", adId);
  return u.toString();
}
