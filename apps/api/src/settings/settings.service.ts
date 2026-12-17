import { Global, Injectable, Module } from "@nestjs/common";
import { DEFAULT_OPTIONAL_SCOPES, SCOPE_CATALOG, type ScopeProvider } from "@socialflow/shared";
import { encryptSecret, decryptSecret } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";

/** Integration keys an admin can set from the UI. `secret` ones are never
 * returned to the client — only whether they're configured. */
export const SETTING_KEYS = [
  { key: "META_APP_ID", group: "Facebook / Instagram", secret: false },
  { key: "META_APP_SECRET", group: "Facebook / Instagram", secret: true },
  { key: "META_PAGE_PUBLIC_CONTENT_ACCESS", group: "Facebook / Instagram", secret: false },
  { key: "GOOGLE_CLIENT_ID", group: "YouTube", secret: false },
  { key: "GOOGLE_CLIENT_SECRET", group: "YouTube", secret: true },
  { key: "YOUTUBE_API_KEY", group: "YouTube", secret: true },
  { key: "TIKTOK_CLIENT_KEY", group: "TikTok", secret: false },
  { key: "TIKTOK_CLIENT_SECRET", group: "TikTok", secret: true },
  { key: "X_BEARER_TOKEN", group: "X (Twitter)", secret: true },
  { key: "REDDIT_CLIENT_ID", group: "Reddit", secret: false },
  { key: "REDDIT_CLIENT_SECRET", group: "Reddit", secret: true },
  { key: "TIKTOK_APP_AUDITED", group: "TikTok", secret: false },
  { key: "STRIPE_SECRET_KEY", group: "Billing — Stripe", secret: true },
  { key: "STRIPE_WEBHOOK_SECRET", group: "Billing — Stripe", secret: true },
  { key: "PAYPAL_CLIENT_ID", group: "Billing — PayPal", secret: false },
  { key: "PAYPAL_CLIENT_SECRET", group: "Billing — PayPal", secret: true },
  { key: "PAYWAY_MERCHANT_ID", group: "Billing — ABA PayWay", secret: false },
  { key: "PAYWAY_API_KEY", group: "Billing — ABA PayWay", secret: true },
  { key: "SMTP_HOST", group: "Email (SMTP)", secret: false },
  { key: "SMTP_PORT", group: "Email (SMTP)", secret: false },
  { key: "SMTP_USER", group: "Email (SMTP)", secret: false },
  { key: "SMTP_PASS", group: "Email (SMTP)", secret: true },
  { key: "MAIL_FROM", group: "Email (SMTP)", secret: false },
  { key: "META_OPTIONAL_SCOPES", group: "OAuth scopes", secret: false },
  { key: "TIKTOK_OPTIONAL_SCOPES", group: "OAuth scopes", secret: false },
  { key: "ADMIN_EMAILS", group: "Access", secret: false },
  { key: "ALERT_WEBHOOK_URL", group: "Monitoring", secret: true },
] as const;

const KEY_SET = new Set<string>(SETTING_KEYS.map((s) => s.key));

/**
 * Platform integration settings. Values are stored encrypted in the DB and read
 * at runtime, falling back to the process environment when unset — so operators
 * can configure integrations from the admin UI without redeploying, and env
 * still works for anything not set in the DB. Secret values are never returned.
 */
@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Resolve a setting: DB (decrypted) → env → "". */
  async get(key: string): Promise<string> {
    const row = await this.prisma.platformSetting.findUnique({ where: { key } });
    if (row) {
      try { return decryptSecret(row.value); } catch { /* corrupt → fall through */ }
    }
    return process.env[key] ?? "";
  }

  /** Upsert settings. An empty value unsets the key (falls back to env). */
  async setMany(entries: Record<string, string>): Promise<void> {
    for (const [key, raw] of Object.entries(entries)) {
      if (!KEY_SET.has(key)) continue; // ignore unknown keys
      const value = (raw ?? "").trim();
      if (!value) {
        await this.prisma.platformSetting.deleteMany({ where: { key } });
      } else {
        await this.prisma.platformSetting.upsert({
          where: { key },
          create: { key, value: encryptSecret(value) },
          update: { value: encryptSecret(value) },
        });
      }
    }
  }

  /** Masked status for the admin UI — configured flags + source, never secrets.
   * Non-secret values (ids, ADMIN_EMAILS) are returned to help the operator. */
  /** Field help shown in Admin → Integrations (scope lists come from the shared catalog). */
  private hint(key: string): string | null {
    const scopeHint = (provider: ScopeProvider) => {
      const optional = SCOPE_CATALOG[provider].filter((x) => !x.required);
      return `Optional permissions your ${provider === "META" ? "Meta" : "TikTok"} app is approved for, comma-separated (or "none"). ` +
        `Allowed: ${optional.map((x) => `${x.scope} (${x.purpose})`).join("; ")}. ` +
        `Empty = default: ${DEFAULT_OPTIONAL_SCOPES[provider].join(", ") || "none"}. ` +
        `Always requested: ${SCOPE_CATALOG[provider].filter((x) => x.required).map((x) => x.scope).join(", ")}.`;
    };
    if (key === "META_OPTIONAL_SCOPES") return scopeHint("META");
    if (key === "TIKTOK_OPTIONAL_SCOPES") return scopeHint("TIKTOK");
    if (key === "X_BEARER_TOKEN") {
      return "Optional. An X API app bearer token (developer.x.com). Lets link imports read public posts through the X API v2, which returns the video's MP4 renditions. Your X API plan's read limits apply.";
    }
    if (key === "REDDIT_CLIENT_ID" || key === "REDDIT_CLIENT_SECRET") {
      return "Optional. A Reddit app (reddit.com/prefs/apps). Lets link imports read public posts through Reddit's API (app-only OAuth); Reddit-hosted video and audio are merged with ffmpeg. Follow Reddit's Data API Terms; commercial use needs Reddit's approval.";
    }
    if (key === "YOUTUBE_API_KEY") {
      return "Optional. A YouTube Data API v3 key (Google Cloud → APIs & Services → Credentials) adds duration, channel and HD/SD to link previews and detects removed or private videos. The API provides metadata only — never the video file.";
    }
    if (key === "META_PAGE_PUBLIC_CONTENT_ACCESS") {
      return 'Set to "yes" only after Meta approves your app for the Page Public Content Access feature. Then a public Facebook Page video link is requested through the Graph API with the connected user\'s token, and imported when Meta returns its file (source). Without it, only videos on Pages connected to this workspace can be imported.';
    }
    if (key === "ALERT_WEBHOOK_URL") {
      return "Incoming-webhook URL (Slack, Discord, Mattermost, Google Chat). The worker posts here when publishing needs attention: jobs parked for a status check over an hour, stuck jobs recovered, failures in the last hour.";
    }
    if (key === "TIKTOK_APP_AUDITED") {
      return 'Set to "yes" only after TikTok approves your app in the Content Posting API audit. TikTok\'s API has no way to read this, so diagnostics rely on it. ' +
        "Until then TikTok limits the app to private (SELF_ONLY) posts, to private accounts, and to 5 posting users per 24 hours.";
    }
    return null;
  }

  async status() {
    const rows = await this.prisma.platformSetting.findMany();
    const inDb = new Set(rows.map((r) => r.key));
    const out: { key: string; group: string; secret: boolean; configured: boolean; source: "db" | "env" | "unset"; value: string | null; hint: string | null }[] = [];
    for (const s of SETTING_KEYS) {
      const source: "db" | "env" | "unset" = inDb.has(s.key) ? "db" : process.env[s.key] ? "env" : "unset";
      const configured = source !== "unset";
      let value: string | null = null;
      if (!s.secret && configured) value = await this.get(s.key); // safe to reveal (ids / emails)
      out.push({ key: s.key, group: s.group, secret: s.secret, configured, source, value, hint: this.hint(s.key) });
    }
    return out;
  }
}

@Global()
@Module({ providers: [SettingsService], exports: [SettingsService] })
export class SettingsModule {}
