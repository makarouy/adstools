export type SupportedLocale = "en" | "km";
export type Provider = "FACEBOOK" | "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
export type FeatureKey =
  | "social_accounts"
  | "monthly_posts"
  | "team_members"
  | "ai_credits"
  | "analytics";

/** Default plan catalogue, seeded into the database. limit = null means unlimited. */
export interface PlanDefinition {
  code: string;
  name: string;
  priceCents: number;
  interval: "MONTH" | "YEAR";
  features: { key: FeatureKey; limit: number | null }[];
}

export const PLAN_CATALOG: PlanDefinition[] = [
  {
    code: "free",
    name: "Free",
    priceCents: 0,
    interval: "MONTH",
    features: [
      { key: "social_accounts", limit: 2 },
      { key: "monthly_posts", limit: 30 },
      { key: "team_members", limit: 1 },
      { key: "ai_credits", limit: 0 },
      { key: "analytics", limit: 0 },
    ],
  },
  {
    code: "pro",
    name: "Pro",
    priceCents: 1500,
    interval: "MONTH",
    features: [
      { key: "social_accounts", limit: 25 },
      { key: "monthly_posts", limit: 1000 },
      { key: "team_members", limit: 5 },
      { key: "ai_credits", limit: 100 },
      { key: "analytics", limit: 1 },
    ],
  },
  {
    code: "business",
    name: "Business",
    priceCents: 4900,
    interval: "MONTH",
    features: [
      { key: "social_accounts", limit: null },
      { key: "monthly_posts", limit: null },
      { key: "team_members", limit: 25 },
      { key: "ai_credits", limit: 1000 },
      { key: "analytics", limit: 1 },
    ],
  },
];

export * from "./crypto";
export * from "./totp";
export * from "./payway";
export * from "./url-import";
export * from "./media-sources";
export * from "./oauth-scopes";
export * from "./carousel";
export * from "./publishing-capabilities";
export * from "./scheduling";
export { presign, s3ConfigFromEnv, mediaPublicUrl } from "./s3";
export type { S3Config } from "./s3";

export * from "./jwt";
export * as facebook from "./providers/facebook";
export * as instagram from "./providers/instagram";
export * as youtube from "./providers/youtube";
export * as tiktok from "./providers/tiktok";
export { CTA_TYPES, FACEBOOK_SCOPES } from "./providers/facebook";
export type { CtaType, PublishKind, CarouselCard } from "./providers/facebook";
export { YOUTUBE_SCOPES } from "./providers/youtube";
export { TIKTOK_SCOPES } from "./providers/tiktok";
export * from "./alerts";
export * from "./meta-ads";
