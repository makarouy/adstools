/**
 * Which OAuth scopes adstools requests, per provider — the single source for
 * login URLs, re-consent, and permission diagnostics.
 *
 * `required` scopes are needed for publishing and always requested.
 * `optional` scopes power extra features and are requested only when an
 * operator has enabled them (Admin → Integrations), because in Live mode a
 * provider rejects scopes the app hasn't been approved for ("Invalid Scopes").
 * Unknown names in the setting are ignored — never requested.
 */
export type ScopeProvider = "META" | "YOUTUBE" | "TIKTOK";

export interface ScopeInfo {
  scope: string;
  required: boolean;
  purpose: string;
}

export const SCOPE_CATALOG: Record<ScopeProvider, ScopeInfo[]> = {
  META: [
    { scope: "pages_show_list", required: true, purpose: "List the Pages you manage" },
    { scope: "pages_read_engagement", required: true, purpose: "Read Page details needed to publish" },
    { scope: "pages_manage_posts", required: true, purpose: "Publish and schedule Page posts" },
    { scope: "instagram_basic", required: true, purpose: "Read linked Instagram professional accounts" },
    { scope: "instagram_content_publish", required: true, purpose: "Publish to Instagram" },
    { scope: "pages_manage_engagement", required: false, purpose: "Auto-reply to Page comments" },
    { scope: "business_management", required: false, purpose: "Pages owned through Business Manager" },
    { scope: "pages_read_user_content", required: false, purpose: "Read visitors' comments on Page posts" },
    { scope: "ads_read", required: false, purpose: "Instagram publishing limits when Page access comes through Business Manager" },
    { scope: "ads_management", required: false, purpose: "Create carousel ads (with buttons) in your ad accounts, as paused drafts" },
  ],
  YOUTUBE: [
    { scope: "https://www.googleapis.com/auth/youtube.upload", required: true, purpose: "Upload videos" },
    { scope: "https://www.googleapis.com/auth/youtube.readonly", required: true, purpose: "Read your channel and video status" },
  ],
  TIKTOK: [
    { scope: "user.info.basic", required: true, purpose: "Identify your TikTok account" },
    { scope: "video.publish", required: true, purpose: "Post videos" },
    { scope: "video.list", required: false, purpose: "Video analytics" },
  ],
};

/** Optional scopes enabled when the operator hasn't configured any (matches pre-catalog behaviour). */
export const DEFAULT_OPTIONAL_SCOPES: Record<ScopeProvider, string[]> = {
  META: ["pages_manage_engagement", "business_management"],
  YOUTUBE: [],
  TIKTOK: [],
};

/** Setting key that lists a provider's approved optional scopes. */
export const OPTIONAL_SCOPES_SETTING: Record<ScopeProvider, string | null> = {
  META: "META_OPTIONAL_SCOPES",
  YOUTUBE: null,
  TIKTOK: "TIKTOK_OPTIONAL_SCOPES",
};

/**
 * Optional scopes from the setting value. Empty/unset → defaults; "none" → no
 * optional scopes; names not in the catalog are dropped.
 */
export function approvedOptionalScopes(provider: ScopeProvider, setting: string | null | undefined): string[] {
  const raw = (setting ?? "").trim();
  if (!raw) return [...DEFAULT_OPTIONAL_SCOPES[provider]];
  if (raw.toLowerCase() === "none") return [];
  const allowed = new Set(SCOPE_CATALOG[provider].filter((s) => !s.required).map((s) => s.scope));
  return [...new Set(raw.split(/[\s,]+/).filter((s) => allowed.has(s)))];
}

/** Every scope adstools will request: required + approved optional, catalog order. */
export function requestedScopes(provider: ScopeProvider, setting: string | null | undefined): string[] {
  const optional = new Set(approvedOptionalScopes(provider, setting));
  return SCOPE_CATALOG[provider].filter((s) => s.required || optional.has(s.scope)).map((s) => s.scope);
}

export function scopeProviderFor(accountProvider: string): ScopeProvider | null {
  if (accountProvider === "FACEBOOK" || accountProvider === "INSTAGRAM") return "META";
  if (accountProvider === "YOUTUBE") return "YOUTUBE";
  if (accountProvider === "TIKTOK") return "TIKTOK";
  return null;
}

export function scopePurpose(provider: ScopeProvider, scope: string): string | null {
  return SCOPE_CATALOG[provider].find((s) => s.scope === scope)?.purpose ?? null;
}
