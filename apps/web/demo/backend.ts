/**
 * Demo backend: answers the web app's API calls in the browser with sample
 * data, so the real pages run without the API, database, worker or any social
 * network. Link detection, platform rules and carousel-ad validation are the
 * real shared code (@socialflow/shared sources); everything that would reach
 * Meta, YouTube, TikTok, yt-dlp or storage is simulated and labelled "demo".
 */
import { classifyUrl, normalizeImportUrl } from "../../../packages/shared/src/url-import";
import { inspectSource, publicFormats, bestFormat } from "../../../packages/shared/src/media-sources";
import { openDemoLink } from "./navigation";
import { CAROUSEL_AD_CTAS, CAROUSEL_AD_LIMITS, PAGE_POST_CTAS, carouselAdWarnings, validateCarouselAdSpec, type CarouselAdSpec } from "../../../packages/shared/src/meta-ads";

declare const __DEMO_PLANS__: { code: string; name: string; priceCents: number; interval: string; features: { key: string; limit: number | null }[] }[];
declare const __DEMO_SETTINGS__: { key: string; group: string; secret: boolean }[];

export const DEMO_API = "https://demo.adstools.invalid/v1";
const WS = "11111111-1111-4111-8111-111111111111";
const now = () => Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
let seq = 100;
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const sec = (ms: number) => Math.floor(ms / 1000);

/* ---------- pictures (data: URIs; remote images can't load in the demo) ---------- */
const PALETTE = ["#e4572e", "#2e86ab", "#76b041", "#f2a541", "#7b2cbf", "#ef476f", "#118ab2", "#06a77d"];
export function art(label: string, i = 0, w = 640, h = 360): string {
  const c = PALETTE[i % PALETTE.length]!;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}' viewBox='0 0 ${w} ${h}'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='${c}'/><stop offset='1' stop-color='#14182b'/></linearGradient></defs><rect width='${w}' height='${h}' fill='url(#g)'/><circle cx='${w * 0.82}' cy='${h * 0.22}' r='${h * 0.16}' fill='#ffffff22'/><text x='50%' y='54%' font-size='${Math.round(h / 8)}' text-anchor='middle' fill='#fff' font-family='system-ui,sans-serif' font-weight='700'>${label.replace(/[<&'"]/g, "")}</text></svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}

/* ---------- state ---------- */
type Media = { id: string; fileName: string; mimeType: string; sizeBytes: number; status: string; source: string; thumbnail: string | null; url: string | null; durationSec: number | null; error: string | null; createdAt: string };
type Imp = { id: string; url: string; started: number; platform: string | null; kind: string; title: string | null; thumb: string | null; author: string | null; durationSec: number | null; fate: "ok" | "original" | "permission" | "unavailable" | "connected"; reason: string | null; formatLabel: string | null; canceled: boolean; retries: number; mediaType: string; sizeBytes: number };

const media: Media[] = [
  ["spring-film.mp4", "video/mp4", 18_300_000, 42, "Spring film"],
  ["sneakers.jpg", "image/jpeg", 930_000, null, "Sneakers"],
  ["leather-bag.jpg", "image/jpeg", 812_000, null, "Leather bag"],
  ["behind-the-scenes.mp4", "video/mp4", 26_100_000, 64, "Behind the scenes"],
  ["store-front.jpg", "image/jpeg", 1_200_000, null, "Store front"],
  ["product-demo.mp4", "video/mp4", 12_800_000, 31, "Product demo"],
].map(([f, m, s, d, label], i) => ({
  id: uid(), fileName: f as string, mimeType: m as string, sizeBytes: s as number, status: "READY", source: i % 3 === 0 ? "URL_SOCIAL" : "UPLOAD",
  thumbnail: art(label as string, i), url: (m as string).startsWith("image") ? art(label as string, i, 800, 800) : null, durationSec: d as number | null, error: null, createdAt: iso(now() - (i + 1) * 3600_000 * 7),
}));
const imports = new Map<string, Imp>();
const uploads = new Map<string, { file?: Blob; name: string; mime: string; size: number }>();

const accounts = [
  { id: uid(), provider: "FACEBOOK", displayName: "Dara Sok", status: "ACTIVE", health: "connected" as const, tokenExpiresAt: iso(now() + 50 * 86400_000), scopes: ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "pages_manage_engagement", "business_management", "ads_management"],
    profiles: [{ id: uid(), name: "Kampot Kicks", type: "page", pageId: "104200000000001" }, { id: uid(), name: "Kampot Kicks Café", type: "page", pageId: "104200000000002" }] },
  { id: uid(), provider: "INSTAGRAM", displayName: "@kampotkicks", status: "ACTIVE", health: "connected" as const, tokenExpiresAt: iso(now() + 50 * 86400_000), scopes: ["instagram_basic", "instagram_content_publish"],
    profiles: [{ id: uid(), name: "@kampotkicks", type: "instagram_business", pageId: "178400000000001" }] },
  { id: uid(), provider: "YOUTUBE", displayName: "Kampot Kicks", status: "ACTIVE", health: "connected" as const, tokenExpiresAt: iso(now() + 3600_000), scopes: ["youtube.upload", "youtube.readonly"],
    profiles: [{ id: uid(), name: "Kampot Kicks", type: "channel", pageId: "UCdemo000000000000000001" }] },
  { id: uid(), provider: "TIKTOK", displayName: "@kampot.kicks", status: "ACTIVE", health: "expiring_soon" as const, tokenExpiresAt: iso(now() + 2 * 86400_000), scopes: ["user.info.basic", "video.publish"],
    profiles: [{ id: uid(), name: "@kampot.kicks", type: "tiktok_user", pageId: "tt-demo-1" }] },
];
const removalTokens = new Map<string, string>();
const profileById = (id: string) => accounts.flatMap((a) => a.profiles.map((p) => ({ ...p, provider: a.provider }))).find((p) => p.id === id);

type Post = { id: string; status: string; caption: string | null; kind: string; createdAt: number; scheduledAt: number | null; profileIds: string[]; link?: string | null; title?: string | null; mediaCount?: number;
  /** Per-Page outcome; a "live" time simulates Facebook confirming a publish (demo only). */
  results?: Record<string, { status: string; error?: string; live?: number }> };
const posts: Post[] = [
  { id: uid(), status: "PUBLISHED", caption: "New season, made in Kampot 👟", kind: "photos", createdAt: now() - 3 * 86400_000, scheduledAt: null, profileIds: [accounts[0]!.profiles[0]!.id, accounts[1]!.profiles[0]!.id] },
  { id: uid(), status: "PUBLISHED", caption: "Behind the scenes at the workshop", kind: "video", createdAt: now() - 2 * 86400_000, scheduledAt: null, profileIds: [accounts[2]!.profiles[0]!.id] },
  { id: uid(), status: "SCHEDULED", caption: "Weekend sale — 20% off all bags", kind: "carousel", createdAt: now() - 3600_000, scheduledAt: now() + 2 * 86400_000, profileIds: [accounts[0]!.profiles[0]!.id] },
  { id: uid(), status: "SCHEDULED", caption: "Product demo reel", kind: "reel", createdAt: now() - 7200_000, scheduledAt: now() + 5 * 86400_000, profileIds: [accounts[1]!.profiles[0]!.id, accounts[3]!.profiles[0]!.id] },
  { id: uid(), status: "FAILED", caption: "Store opening hours update", kind: "text", createdAt: now() - 86400_000, scheduledAt: null, profileIds: [accounts[0]!.profiles[1]!.id],
    results: { [accounts[0]!.profiles[1]!.id]: { status: "FAILED", error: "(#200) The Page token is missing pages_manage_posts. Reconnect the Page in Pages." } } },
  { id: uid(), status: "PARTIALLY_PUBLISHED", caption: "Fresh drop: canvas sneakers 🎒", kind: "video", createdAt: now() - 5 * 3600_000, scheduledAt: null, mediaCount: 1,
    profileIds: [accounts[0]!.profiles[0]!.id, accounts[0]!.profiles[1]!.id],
    results: { [accounts[0]!.profiles[0]!.id]: { status: "PUBLISHED" }, [accounts[0]!.profiles[1]!.id]: { status: "FAILED", error: "(#6000) Video upload timed out on Facebook's side. Nothing was posted; you can retry." } } },
];
/** Demo stand-in for the API's post view: each Page has its own result. */
function postView(p: Post) {
  const t = now();
  const targets = p.profileIds.map((id, i) => {
    const pr = profileById(id);
    const r = p.results?.[id];
    if (r?.live && r.live <= t) { r.status = "PUBLISHED"; delete r.live; }
    const status = r?.status ?? (p.status === "PARTIALLY_PUBLISHED" ? "PUBLISHED" : p.status);
    const published = status === "PUBLISHED";
    const fbId = published ? `${pr?.pageId ?? "1042"}_${String(9_000_000 + (p.createdAt % 997) * 10 + i)}` : null;
    return {
      id: `${p.id}:${id}`, profileId: id, profile: pr?.name ?? "Page", provider: pr?.provider ?? "FACEBOOK", status, jobStatus: status === "FAILED" ? "FAILED" : status === "PUBLISHED" ? "SUCCEEDED" : "QUEUED",
      error: r?.error ?? null, attempts: status === "FAILED" ? 3 : published ? 1 : 0, providerPostId: fbId, permalink: fbId ? `https://www.facebook.com/${fbId}` : null,
      publishedAt: published ? iso(p.createdAt + 60_000) : null, canRetry: status === "FAILED", needsReconciliation: false,
    };
  });
  const st = targets.map((x) => x.status);
  if (["PROCESSING", "PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED"].includes(p.status)) {
    p.status = st.some((x) => x === "PROCESSING" || x === "PENDING") ? "PROCESSING" : st.every((x) => x === "PUBLISHED") ? "PUBLISHED" : st.some((x) => x === "PUBLISHED") ? "PARTIALLY_PUBLISHED" : "FAILED";
  }
  return {
    id: p.id, status: p.status, caption: p.caption, kind: p.kind, link: p.link ?? null, title: p.title ?? null, firstComment: null,
    scheduledAt: p.scheduledAt ? Math.floor(p.scheduledAt / 1000) : null, createdAt: iso(p.createdAt), updatedAt: iso(p.createdAt),
    targetCount: p.profileIds.length, mediaCount: p.mediaCount ?? (p.kind === "text" ? 0 : 1), targets,
    canEdit: p.status === "DRAFT" || p.status === "SCHEDULED", canCancel: p.status === "SCHEDULED", canPublish: p.status === "DRAFT", canRetry: targets.some((x) => x.canRetry),
  };
}
const rules = [
  { id: uid(), page: "Kampot Kicks", keywords: ["price", "តម្លៃ"], replyText: "Thanks! We sent you the price list in Messenger 🙏", mentionAuthor: true, delaySeconds: 30, enabled: true, replyCount: 42, lastError: null as string | null },
  { id: uid(), page: "Kampot Kicks Café", keywords: ["open", "hours"], replyText: "We're open 7am–9pm every day ☕", mentionAuthor: false, delaySeconds: 10, enabled: false, replyCount: 7, lastError: null as string | null },
];
const members = [
  { userId: uid(), name: "Dara Sok", email: "dara@kampotkicks.example", role: "OWNER", isOwner: true },
  { userId: uid(), name: "Sophea Lim", email: "sophea@kampotkicks.example", role: "EDITOR", isOwner: false },
  { userId: uid(), name: "Vichea Chan", email: "vichea@kampotkicks.example", role: "ANALYST", isOwner: false },
];
const invites = [{ id: uid(), email: "new.designer@kampotkicks.example", role: "EDITOR", expiresAt: iso(now() + 6 * 86400_000), createdAt: iso(now() - 86400_000) }];
const ads = new Map<string, { id: string; started: number; spec: CarouselAdSpec; adAccountId: string; pageId: string }>();
const me = { id: uid(), name: "Dara Sok", email: "dara@kampotkicks.example", emailVerified: true, twoFactorEnabled: false, backupCodesLeft: 0 };
const settingsValues: Record<string, string> = { META_APP_ID: "1234567890", META_OPTIONAL_SCOPES: "pages_manage_engagement business_management ads_management", YOUTUBE_API_KEY: "set", X_BEARER_TOKEN: "" };

/* ---------- import simulation (time-based; nothing is downloaded) ---------- */
function importView(i: Imp) {
  const t = (now() - i.started) / 1000;
  const base = {
    id: i.id, fileName: i.title ? `${i.title.slice(0, 40)}.mp4` : "imported-video.mp4", mimeType: i.mediaType === "image" ? "image/jpeg" : "video/mp4", sizeBytes: 0, error: null as string | null,
    title: i.title, thumbnail: i.thumb, author: i.author, platform: i.platform, sourceKind: i.kind, sourceUrl: i.url, durationSec: i.durationSec, format: null as string | null,
    authorizedVia: null as string | null, width: null as number | null, height: null as number | null, definition: null, needs: null as string | null, retries: i.retries, canRetry: false,
    canCancel: false, formatLabel: i.formatLabel, audioMerged: false, source: i.platform, duplicateOf: null, url: null as string | null, progress: null as unknown, stage: null as string | null,
  };
  if (i.canceled) return { ...base, status: "FAILED", importStatus: "canceled", error: "Canceled.", canRetry: true };
  if (i.fate !== "ok" && t > 2) {
    const needs = i.fate === "original" ? "original_file" : i.fate === "connected" ? "connected_account" : i.fate;
    const st = i.fate === "original" ? "original_required" : i.fate === "connected" ? "connected_account_required" : i.fate === "permission" ? "permission_required" : "unavailable";
    return { ...base, status: "UNSUPPORTED_SOURCE", importStatus: st, needs, error: i.reason, canRetry: i.fate === "permission" || i.fate === "connected" };
  }
  const total = i.sizeBytes;
  if (t < 1.5) return { ...base, status: "PROCESSING", importStatus: "checking_access", stage: "resolving", canCancel: true };
  if (t < 9) {
    const p = Math.min(0.99, (t - 1.5) / 7.5);
    return { ...base, status: "PROCESSING", importStatus: "downloading", stage: "downloading", canCancel: true,
      progress: { bytes: Math.round(total * p), total, percent: Math.round(p * 100), speedBps: 2_400_000 + Math.round(Math.sin(t) * 400_000), etaSec: Math.max(1, Math.round((9 - t))), part: p > 0.8 && i.kind === "social" ? 2 : 1 } };
  }
  if (t < 11) return { ...base, status: "PROCESSING", importStatus: "processing", stage: "verifying", canCancel: true };
  if (t < 12.5) return { ...base, status: "PROCESSING", importStatus: "uploading", stage: "uploading", canCancel: true };
  const isImg = i.mediaType === "image";
  if (!media.some((m) => m.id === i.id)) {
    media.unshift({ id: i.id, fileName: base.fileName.replace(/\.mp4$/, isImg ? ".jpg" : ".mp4"), mimeType: base.mimeType, sizeBytes: total, status: "READY", source: i.kind === "social" ? "URL_SOCIAL" : "URL_DIRECT", thumbnail: i.thumb, url: isImg ? i.thumb : null, durationSec: i.durationSec, error: null, createdAt: iso(now()) });
  }
  return { ...base, status: "READY", importStatus: "completed", stage: "done", sizeBytes: total, format: isImg ? "jpg" : "mp4", width: isImg ? 1080 : 1920, height: isImg ? 1080 : 1080, url: i.thumb, authorizedVia: i.kind === "social" ? "extractor" : null };
}

function demoPreviewMeta(url: string, i: number) {
  const c = classifyUrl(url);
  const name = c.platform ?? c.cloud ?? c.kind;
  const titles: Record<string, string> = { youtube: "Spring launch — full film", facebook: "Behind the scenes at the workshop", tiktok: "30-second product demo", instagram: "Reel: new arrivals", x: "Launch teaser", reddit: "Our launch, behind the scenes", threads: "Thread post", pinterest: "Pin: summer look" };
  const fileTitle = decodeURIComponent(url.split("/").pop()?.split("?")[0] || "") || null;
  return { title: titles[name] ?? fileTitle, thumb: art(titles[name]?.split(/[—:]/)[0]?.trim() ?? (name || "Media"), i + 2), author: c.kind === "social" ? "Kampot Kicks" : null, durationSec: c.kind === "social" ? 30 + i * 17 : null };
}

/* ---------- router ---------- */
type Res = { status: number; body: unknown };
const ok = (body: unknown): Res => ({ status: 200, body });
const bad = (message: string, status = 400): Res => ({ status, body: { message } });

async function handle(method: string, path: string, q: URLSearchParams, body: any): Promise<Res> {
  const m = (re: RegExp) => path.match(re);
  let r: RegExpMatchArray | null;

  // auth & account
  if (path === "/auth/login" || path === "/auth/register" || path === "/auth/refresh") return ok({ accessToken: "demo-access", refreshToken: "demo-refresh" });
  if (path === "/auth/me") return ok(me);
  if (path === "/auth/logout") return ok({ ok: true });
  if (path === "/auth/verify-email") return ok({ verified: true });
  if (path === "/auth/resend-verification") return ok({ sent: true });
  if (path === "/auth/forgot-password") return ok({ ok: true });
  if (path === "/auth/reset-password") return ok({ reset: true });
  if (path === "/auth/2fa/setup") return ok({ secret: "JBSWY3DPEHPK3PXP", otpauthUrl: "otpauth://totp/adstools:dara@kampotkicks.example?secret=JBSWY3DPEHPK3PXP&issuer=adstools" });
  if (path === "/auth/2fa/enable") { if (!/^\d{6}$/.test(body?.code ?? "")) return bad("Enter the 6-digit code (demo: any 6 digits)."); me.twoFactorEnabled = true; me.backupCodesLeft = 8; return ok({ enabled: true, backupCodes: ["8F2K-1Q9D", "Z4T7-PL0S", "M3N8-XC2V", "R6B1-WQ5E", "Y9U4-HJ7K", "D2G5-AS8F", "K7L3-ZX1C", "P0O9-IU6Y"] }); }
  if (path === "/auth/2fa/disable") { me.twoFactorEnabled = false; me.backupCodesLeft = 0; return ok({ disabled: true }); }
  if (path === "/auth/2fa/backup-codes") return ok({ backupCodes: ["A1B2-C3D4", "E5F6-G7H8", "I9J0-K1L2", "M3N4-O5P6", "Q7R8-S9T0", "U1V2-W3X4", "Y5Z6-A7B8", "C9D0-E1F2"] });
  if (path === "/workspaces" && method === "GET") return ok([{ id: WS, name: "Kampot Kicks", slug: "kampot-kicks", role: "OWNER" }, { id: "22222222-2222-4222-8222-222222222222", name: "Demo agency", slug: "demo-agency", role: "EDITOR" }]);
  if (path === "/workspaces" && method === "POST") return ok({ id: WS });
  if (path === "/invites/accept") return ok({ workspaceId: WS, role: "EDITOR" });

  // social accounts
  if ((r = m(/^\/social\/workspaces\/[^/]+\/accounts$/))) {
    return ok(accounts.map((a) => ({
      id: a.id, provider: a.provider, displayName: a.displayName, status: a.status, health: a.health, tokenExpiresAt: a.tokenExpiresAt,
      profiles: a.profiles.map((p) => ({ id: p.id, name: p.name, type: p.type, providerProfileId: p.pageId, eligibility: { canPublish: true, checkedAt: iso(now() - 600_000), problems: a.provider === "TIKTOK" ? ["Access expires in 2 days — refresh the connection."] : [] } })),
    })));
  }
  if ((r = m(/^\/social\/workspaces\/[^/]+\/(facebook|youtube|tiktok)\/connect$/))) return ok({ authorizeUrl: "#dashboard-accounts" });
  if ((r = m(/^\/social\/workspaces\/[^/]+\/accounts\/([^/]+)\/reconsent$/))) return ok({ authorizeUrl: "#dashboard-accounts" });
  if ((r = m(/^\/social\/workspaces\/[^/]+\/accounts\/([^/]+)\/diagnostics$/))) {
    const a = accounts.find((x) => x.id === r![1]);
    if (!a) return bad("Not found", 404);
    return ok({
      accountId: a.id, provider: a.provider, connectionStatus: a.status, tokenValidity: "valid", grantedScopes: a.scopes, requiredScopes: a.scopes.slice(0, 3), missingScopes: [], declinedScopes: [],
      canReconsent: true, scopesCheckedAt: iso(now() - 300_000), diagnosticError: null, note: "Demo data: permissions are not checked against the real provider.",
      granularScopes: a.scopes.map((s) => ({ scope: s, targetIds: null })),
      profiles: a.profiles.map((p) => ({ id: p.id, name: p.name, type: p.type, pageTasks: a.provider === "FACEBOOK" ? ["CREATE_CONTENT", "MODERATE", "ADVERTISE"] : null, canCreateContent: true, metaTargetedScopes: [], metaScopesApplyingToAllTargets: [],
        eligibility: { canPublish: true, checkedAt: iso(now()), checks: [{ id: "token", label: "Access token", status: "pass", detail: "Valid (demo)." }, { id: "permissions", label: "Publishing permissions", status: "pass", detail: `Granted: ${a.scopes.slice(0, 3).join(", ")}.` }] } })),
    });
  }
  if ((r = m(/^\/social\/workspaces\/[^/]+\/accounts\/([^/]+)\/removal$/)) && method === "POST") {
    const a = accounts.find((x) => x.id === r![1]);
    if (!a) return bad("Account not found", 404);
    const group = accounts.filter((x) => x === a || (a.provider === "FACEBOOK" && x.provider === "INSTAGRAM"));
    const ids = new Set(group.flatMap((x) => x.profiles.map((p) => p.id)));
    const open = posts.filter((p) => ["SCHEDULED", "PENDING"].includes(p.status) && p.profileIds.some((id) => ids.has(id))).length;
    if (open) return bad(`${open} scheduled or in-progress post${open === 1 ? "" : "s"} still go${open === 1 ? "es" : ""} to this account. Cancel or move ${open === 1 ? "it" : "them"} in the Calendar first.`, 400);
    const token = `demo-${a.id}-${uid()}`;
    removalTokens.set(token, a.id);
    // No email exists in the demo: open the confirmation page the way the emailed link would.
    setTimeout(() => openDemoLink(`/confirm-account-removal?token=${encodeURIComponent(token)}`), 1800);
    return ok({ sentTo: "dara@kampotkicks.example (demo: no email is sent — the confirmation page opens by itself)", accounts: group.map((x) => x.displayName) });
  }
  if (path === "/social/account-removal/describe" || path === "/social/account-removal/confirm") {
    const token = String((body as { token?: string })?.token ?? "");
    const id = removalTokens.get(token);
    const a = accounts.find((x) => x.id === id);
    if (!id || !a) return bad("This link is invalid, already used or expired. Ask for a new one from Social accounts.", 400);
    if (path.endsWith("/describe")) return ok({ accountName: a.displayName, provider: a.provider, expiresAt: new Date(now() + 3600_000).toISOString() });
    removalTokens.delete(token);
    const group = accounts.filter((x) => x === a || (a.provider === "FACEBOOK" && x.provider === "INSTAGRAM"));
    for (const g of group) accounts.splice(accounts.indexOf(g), 1);
    return ok({ removed: group.map((x) => x.displayName), keptForHistory: 1 });
  }
  if ((r = m(/^\/social\/workspaces\/[^/]+\/accounts\/([^/]+)$/)) && method === "DELETE") { const i = accounts.findIndex((a) => a.id === r![1]); if (i >= 0) accounts.splice(i, 1); return ok({ ok: true }); }

  // carousel ads
  if (m(/^\/workspaces\/[^/]+\/ads\/setup$/)) {
    const fb = accounts.find((a) => a.provider === "FACEBOOK");
    return ok({
      ctas: CAROUSEL_AD_CTAS, pagePostCtas: PAGE_POST_CTAS, limits: CAROUSEL_AD_LIMITS, adsPermissionEnabled: true,
      accounts: fb ? [{ socialAccountId: fb.id, name: fb.displayName, hasAdsPermission: true, pages: fb.profiles.map((p) => ({ profileId: p.id, pageId: p.pageId, name: p.name })),
        adAccounts: [{ id: "act_100200300", name: "Kampot Kicks ads", currency: "USD", status: 1 }, { id: "act_100200400", name: "Old account", currency: "USD", status: 2 }], error: null }] : [],
    });
  }
  if (m(/^\/workspaces\/[^/]+\/ads\/carousel$/)) {
    const pp = body.spec.mode === "page_post";
    const spec = { ...body.spec, mode: pp ? "page_post" : "ad", countries: pp ? [] : (body.spec.countries as string[]).map((c) => c.toUpperCase()), ...(pp ? { dailyBudget: 0, ageMin: 0, ageMax: 0 } : {}) } as CarouselAdSpec;
    const errors = validateCarouselAdSpec(spec);
    if (errors.length) return bad(errors.join(" "));
    if (spec.cards.some((c) => !media.some((x) => x.id === c.mediaAssetId && x.status === "READY"))) return bad("A card's media isn't ready yet.");
    const id = uid();
    ads.set(id, { id, started: now(), spec, adAccountId: body.adAccountId, pageId: body.pageProfileId });
    return ok({ ...adView(id), warnings: carouselAdWarnings(spec), currency: "USD" });
  }
  if ((r = m(/^\/workspaces\/[^/]+\/ads\/creations\/([^/]+)$/))) return ads.has(r[1]!) ? ok(adView(r[1]!)) : bad("Ad not found", 404);
  if (m(/^\/workspaces\/[^/]+\/ads\/creations$/)) return ok({ items: [...ads.keys()].map(adView) });

  // posts
  if (m(/^\/workspaces\/[^/]+\/posts$/) && method === "POST") {
    const scheduledAt = typeof body.scheduledAt === "number" ? body.scheduledAt * 1000 : null;
    const ids: string[] = body.socialProfileIds ?? [];
    if (!ids.length) return bad("Choose at least one account.");
    const delay = (Number(body.startDelaySeconds) || 0) * 1000;
    const p: Post = { id: uid(), status: body.draft ? "DRAFT" : scheduledAt ? "SCHEDULED" : "PROCESSING", caption: body.caption ?? null, kind: body.kind ?? "text", createdAt: now(), scheduledAt, profileIds: ids,
      link: body.link ?? null, title: body.title ?? null, mediaCount: (body.mediaAssetIds ?? []).length,
      results: body.draft || scheduledAt ? undefined : Object.fromEntries(ids.map((id) => [id, { status: "PROCESSING", live: now() + 4000 + delay }])) };
    posts.unshift(p);
    return ok({ id: p.id, status: p.status === "PROCESSING" ? "PENDING" : p.status, targets: ids.length });
  }
  if (m(/^\/workspaces\/[^/]+\/posts$/) && method === "GET") {
    const st = (q.get("status") ?? "").split(",").filter(Boolean);
    const text = (q.get("q") ?? "").toLowerCase();
    const before = q.get("before") ? Date.parse(q.get("before")!) : Infinity;
    const list = posts.map(postView).filter((v) => (!st.length || st.includes(v.status)) && (!text || (v.caption ?? "").toLowerCase().includes(text))
      && (!q.get("profileId") || v.targets.some((t) => t.profileId === q.get("profileId"))) && (!q.get("kind") || v.kind === q.get("kind"))
      && Date.parse(v.createdAt) < before && (!q.get("from") || Date.parse(v.createdAt) >= Number(q.get("from")) * 1000) && (!q.get("to") || Date.parse(v.createdAt) <= Number(q.get("to")) * 1000));
    return ok(list.slice(0, Number(q.get("limit")) || 50));
  }
  if ((r = m(/^\/workspaces\/[^/]+\/posts\/([0-9a-f-]{36})$/))) {
    const p = posts.find((x) => x.id === r![1]);
    if (!p) return bad("Post not found", 404);
    if (method === "PATCH") {
      if (!postView(p).canEdit) return bad("This post can't be edited. Duplicate it to make a new draft.");
      if (typeof body.caption === "string") p.caption = body.caption;
      if (body.link !== undefined) p.link = body.link;
      if (body.title !== undefined) p.title = body.title;
    }
    return ok(postView(p));
  }
  if ((r = m(/^\/workspaces\/[^/]+\/posts\/([0-9a-f-]{36})\/(retry|duplicate|publish)$/))) {
    const p = posts.find((x) => x.id === r![1]);
    if (!p) return bad("Post not found", 404);
    if (r[2] === "duplicate") { const c: Post = { ...p, id: uid(), status: "DRAFT", createdAt: now(), scheduledAt: null, results: undefined }; posts.unshift(c); return ok({ id: c.id, status: "DRAFT" }); }
    if (r[2] === "publish") { p.status = "PROCESSING"; p.results = Object.fromEntries(p.profileIds.map((id) => [id, { status: "PROCESSING", live: now() + 4000 }])); return ok({ id: p.id, status: "PENDING" }); }
    const failed = postView(p).targets.filter((t) => t.canRetry);
    if (!failed.length) return bad("No failed Pages to retry.");
    for (const t of failed) p.results![t.profileId] = { status: "PROCESSING", live: now() + 4000 };
    p.status = "PROCESSING";
    return ok({ id: p.id, retried: failed.length });
  }

  // media
  if (m(/^\/workspaces\/[^/]+\/media\/uploads$/)) {
    const id = uid();
    uploads.set(id, { name: body.fileName, mime: body.mimeType, size: body.sizeBytes });
    return ok({ mediaAssetId: id, uploadUrl: `${DEMO_API}/_upload/${id}`, method: "PUT" });
  }
  if ((r = m(/^\/_upload\/([^/]+)$/))) { const u = uploads.get(r[1]!); if (u) u.file = body as Blob; return { status: 200, body: null }; }
  if (m(/^\/workspaces\/[^/]+\/media\/finalize$/)) {
    const u = uploads.get(body.mediaAssetId);
    if (!u) return bad("Upload not found", 404);
    const blobUrl = u.file ? URL.createObjectURL(u.file) : null;
    media.unshift({ id: body.mediaAssetId, fileName: u.name, mimeType: u.mime, sizeBytes: u.size, status: "READY", source: "UPLOAD", thumbnail: u.mime.startsWith("image/") ? blobUrl : art(u.name.slice(0, 18), media.length), url: blobUrl, durationSec: null, error: null, createdAt: iso(now()) });
    return ok({ id: body.mediaAssetId, status: "READY" });
  }
  if ((r = m(/^\/workspaces\/[^/]+\/media\/([0-9a-f-]{36})$/)) && method === "DELETE") { const i = media.findIndex((x) => x.id === r![1]); if (i >= 0) media.splice(i, 1); return ok({ ok: true }); }
  if (m(/^\/workspaces\/[^/]+\/media$/)) return ok(media);

  // link import
  if (m(/^\/workspaces\/[^/]+\/media\/imports\/preview$/)) {
    const ctx = { fetchJson: async () => { throw new Error("demo: no network"); }, mediaExtractor: true, xBearerToken: undefined };
    const items = await Promise.all((body.urls as string[]).slice(0, 20).map(async (input, i) => {
      const n = normalizeImportUrl(input);
      if (!n) return { input, valid: false, error: "Not a valid http(s) link." };
      try { if (/^(localhost|127\.|10\.|192\.168\.)/.test(new URL(n).hostname)) return { input, valid: false, error: "That host is not allowed." }; } catch { /* */ }
      const rep = await inspectSource(n, ctx).catch(() => null);
      if (!rep) return { input, valid: false, error: "Not a valid http(s) link." };
      const c = rep.classification;
      const meta = demoPreviewMeta(rep.normalizedUrl, i);
      const existing = [...imports.values()].find((x) => x.url === rep.normalizedUrl);
      return {
        input, valid: true, normalizedUrl: rep.normalizedUrl, resolvedFrom: rep.resolvedFrom, kind: c.kind, platform: c.platform ?? null, cloud: c.cloud ?? null, source: rep.source, sourceLabel: rep.sourceLabel,
        mediaType: c.mediaType === "unknown" ? "video" : c.mediaType, access: /private/i.test(input) && rep.access.access === "extractor" ? "extractor" : rep.access.access, label: c.label, reason: rep.access.reason,
        title: meta.title, thumbnail: meta.thumb, author: meta.author, durationSec: meta.durationSec, definition: null, metadataVia: "demo", available: true, capabilities: rep.capabilities,
        formats: publicFormats(rep.formats), defaultFormatId: bestFormat(rep.formats)?.id ?? null, requiresRightsConfirmation: c.platform === "youtube" || c.platform === "facebook",
        existing: existing ? { mediaAssetId: existing.id, status: "READY" } : null,
      };
    }));
    return ok({ items });
  }
  const startImport = (input: string, formatId?: string, rights = false) => {
    const n = normalizeImportUrl(input);
    if (!n) throw new Error("Enter a valid http(s) link.");
    const c = classifyUrl(n);
    if ((c.platform === "youtube" || c.platform === "facebook") && !rights) throw new Error("Confirm that you own this video or have the owner's permission to reuse it before importing it.");
    const dup = [...imports.values()].find((x) => x.url === n);
    if (dup) return { mediaAssetId: dup.id, duplicate: true };
    const meta = demoPreviewMeta(n, imports.size);
    const fate: Imp["fate"] = /private/i.test(n) ? "permission" : /removed|deleted/i.test(n) ? "unavailable" : ["tiktok", "threads", "capcut", "pinterest"].includes(c.platform ?? "") ? "original"
      : c.platform === "instagram" ? "connected" : (c.platform === "x" || c.platform === "reddit") ? "original" : "ok";
    const reasons: Record<string, string> = {
      permission: "This YouTube video is private or restricted to certain viewers. adstools only reads public videos — upload the original file instead.",
      unavailable: "This video isn't available (removed, private, or blocked in the server's region).",
      connected: "Imported only if the post belongs to an Instagram professional account connected to this workspace.",
      original: c.platform === "x" || c.platform === "reddit" ? `Reading ${c.platform === "x" ? "X posts" : "Reddit posts"} needs API keys (Admin → Integrations). Without them, upload the original file.` : "This platform doesn't provide the video file through an API. Upload the original file.",
    };
    const id = uid();
    imports.set(id, { id, url: n, started: now(), platform: c.platform ?? null, kind: c.kind, title: meta.title, thumb: meta.thumb, author: meta.author, durationSec: meta.durationSec, fate, reason: reasons[fate] ?? null,
      formatLabel: formatId === "best" ? "Best quality (MP4)" : formatId === "mp4-1080" ? "MP4 up to 1080p (H.264)" : null, canceled: false, retries: 0, mediaType: c.mediaType === "image" ? "image" : "video", sizeBytes: c.mediaType === "image" ? 900_000 : 24_000_000 + imports.size * 3_000_000 });
    return { mediaAssetId: id, duplicate: false, kind: c.kind, platform: c.platform ?? null, cloud: c.cloud ?? null, label: c.label, downloadable: c.downloadable, reason: c.reason ?? null, access: c.access };
  };
  if (m(/^\/workspaces\/[^/]+\/media\/imports\/batch$/)) {
    return ok({ items: (body.urls as string[]).map((input) => { try { return { input, ok: true, ...startImport(input, body.formats?.[input], body.rightsConfirmed === true) }; } catch (e) { return { input, ok: false, error: (e as Error).message }; } }) });
  }
  if (m(/^\/workspaces\/[^/]+\/media\/imports$/) && method === "POST") { try { return ok(startImport(body.url, body.formatId, body.rightsConfirmed === true)); } catch (e) { return bad((e as Error).message); } }
  if (m(/^\/workspaces\/[^/]+\/media\/imports$/) && q.get("ids")) return ok({ items: q.get("ids")!.split(",").map((id) => imports.get(id)).filter(Boolean).map((i) => importView(i!)) });
  if ((r = m(/^\/workspaces\/[^/]+\/media\/imports\/([^/]+)\/cancel$/))) { const i = imports.get(r[1]!); if (!i) return bad("Import not found", 404); i.canceled = true; return ok(importView(i)); }
  if ((r = m(/^\/workspaces\/[^/]+\/media\/imports\/([^/]+)\/retry$/))) { const i = imports.get(r[1]!); if (!i) return bad("Import not found", 404); i.canceled = false; i.retries++; i.started = now(); if (i.fate === "permission" || i.fate === "connected") i.fate = "ok"; return ok(importView(i)); }
  if ((r = m(/^\/workspaces\/[^/]+\/media\/imports\/([^/]+)$/))) { const i = imports.get(r[1]!); return i ? ok(importView(i)) : bad("Import not found", 404); }

  // provider posts
  if ((r = m(/^\/workspaces\/[^/]+\/profiles\/([^/]+)\/provider-posts$/))) {
    const p = profileById(r[1]!);
    return ok({ posts: [0, 1, 2, 3, 4].map((i) => ({ id: `${p?.pageId ?? "p"}_${i}`, message: ["New season, made in Kampot 👟", "Workshop tour this Saturday", "Weekend sale — 20% off", "Thank you for 10k followers!", "Meet our leather artisans"][i]!, time: now() - (i + 1) * 86400_000 * 2, scheduled: q.get("type") === "scheduled" })) });
  }
  if (m(/^\/workspaces\/[^/]+\/profiles\/[^/]+\/provider-posts\/delete$/)) return ok({ deleted: (body.postIds ?? []).length, failed: [] });

  // engagement
  if (m(/^\/workspaces\/[^/]+\/engagement\/rules$/) && method === "GET") return ok(rules);
  if (m(/^\/workspaces\/[^/]+\/engagement\/rules$/) && method === "POST") {
    const prof = profileById(body.socialProfileId ?? body.profileId ?? "");
    const rule = { id: uid(), page: prof?.name ?? "Kampot Kicks", keywords: body.keywords ?? [], replyText: body.replyText ?? "", mentionAuthor: !!body.mentionAuthor, delaySeconds: Number(body.delaySeconds ?? 0), enabled: true, replyCount: 0, lastError: null };
    rules.unshift(rule);
    return ok(rule);
  }
  if ((r = m(/^\/workspaces\/[^/]+\/engagement\/rules\/([^/]+)\/toggle$/))) { const x = rules.find((y) => y.id === r![1]); if (x) x.enabled = !x.enabled; return ok(x ?? {}); }
  if ((r = m(/^\/workspaces\/[^/]+\/engagement\/rules\/([^/]+)$/)) && method === "DELETE") { const i = rules.findIndex((y) => y.id === r![1]); if (i >= 0) rules.splice(i, 1); return ok({ ok: true }); }

  // billing
  if (path === "/billing/plans") return ok(__DEMO_PLANS__);
  if (m(/^\/billing\/workspaces\/[^/]+\/checkout$/)) return ok({ url: "#dashboard-billing" });

  // calendar
  if (m(/^\/workspaces\/[^/]+\/calendar$/)) {
    const from = Number(q.get("from")) * 1000, to = Number(q.get("to")) * 1000;
    const items = posts.filter((p) => { const t = p.scheduledAt ?? p.createdAt; return t >= from && t <= to; }).map((p) => ({
      postId: p.id, caption: p.caption, kind: p.kind, status: p.status, scheduledFor: sec(p.scheduledAt ?? p.createdAt), scheduled: !!p.scheduledAt,
      targets: p.profileIds.map((id) => { const pr = profileById(id); return { provider: pr?.provider ?? "FACEBOOK", profile: pr?.name ?? "Page", status: p.status === "SCHEDULED" ? "PENDING" : p.status, jobStatus: p.status === "SCHEDULED" ? "QUEUED" : "COMPLETED" }; }),
    }));
    return ok({ from: sec(from), to: sec(to), items });
  }
  if ((r = m(/^\/workspaces\/[^/]+\/calendar\/posts\/([^/]+)\/schedule$/))) { const p = posts.find((x) => x.id === r![1]); if (!p) return bad("Post not found", 404); p.scheduledAt = body.scheduledAt * 1000; p.status = "SCHEDULED"; return ok({ id: p.id, status: p.status, scheduledAt: body.scheduledAt }); }
  if ((r = m(/^\/workspaces\/[^/]+\/calendar\/posts\/([^/]+)\/cancel$/))) { const p = posts.find((x) => x.id === r![1]); if (!p) return bad("Post not found", 404); p.status = "CANCELED"; return ok({ id: p.id, status: p.status }); }

  // analytics
  if (m(/^\/workspaces\/[^/]+\/analytics$/)) {
    const rows = posts.filter((p) => p.status === "PUBLISHED").flatMap((p, i) => p.profileIds.map((id, j) => { const pr = profileById(id); return { postId: p.id, caption: p.caption, provider: pr?.provider ?? "FACEBOOK", profile: pr?.name ?? "", metrics: { impressions: 4200 + i * 1800 + j * 700, reach: 3100 + i * 1200 + j * 500, engagement: 310 + i * 90 + j * 40, likes: 240 + i * 60, comments: 31 + i * 9, shares: 12 + i * 4, views: 2600 + i * 1500 }, fetchedAt: iso(now() - 1800_000) }; }));
    const totals: Record<string, number> = {};
    for (const r2 of rows) for (const [k, v] of Object.entries(r2.metrics)) totals[k] = (totals[k] ?? 0) + v;
    return ok({ totals, analyticsEnabled: true, rows });
  }
  if (m(/^\/workspaces\/[^/]+\/analytics\/refresh$/)) return ok({ refreshed: 3, failed: 0, failures: [] });
  if (m(/^\/workspaces\/[^/]+\/analytics\/trends$/)) {
    const days = Array.from({ length: 14 }, (_, i) => new Date(now() - (13 - i) * 86400_000).toISOString().slice(0, 10));
    const wave = (base: number, amp: number, k: number) => days.map((date, i) => ({ date, value: Math.round(base + amp * Math.sin(i / 2 + k) + i * base * 0.03) }));
    return ok({ days, series: [{ metric: "impressions", points: wave(2400, 700, 0) }, { metric: "reach", points: wave(1800, 500, 1) }, { metric: "engagement", points: wave(190, 60, 2) }] });
  }

  // members & invites
  if (m(/^\/workspaces\/[^/]+\/members$/)) return ok(members);
  if ((r = m(/^\/workspaces\/[^/]+\/members\/([^/]+)$/))) {
    const x = members.find((y) => y.userId === r![1]);
    if (method === "DELETE") { const i = members.findIndex((y) => y.userId === r![1]); if (i >= 0) members.splice(i, 1); return ok({ ok: true }); }
    if (x) x.role = body.role; return ok(x ?? {});
  }
  if (m(/^\/workspaces\/[^/]+\/invites$/) && method === "GET") return ok(invites);
  if (m(/^\/workspaces\/[^/]+\/invites$/) && method === "POST") { const inv = { id: uid(), email: body.email, role: body.role, expiresAt: iso(now() + 7 * 86400_000), createdAt: iso(now()) }; invites.unshift(inv); return ok(inv); }
  if ((r = m(/^\/workspaces\/[^/]+\/invites\/([^/]+)\/revoke$/))) { const i = invites.findIndex((y) => y.id === r![1]); if (i >= 0) invites.splice(i, 1); return ok({ ok: true }); }

  // admin
  if (path === "/admin/access") return ok({ admin: true });
  if (path === "/admin/overview") return ok({ totals: { users: 128, workspaces: 54, posts: 3912, payingCustomers: 19, revenueCents: 38_700 }, queue: { waiting: 2, active: 1, delayed: 14, failed: 3 }, needsReconciliation: 1, recentFailures: [{ id: "job_8812", error: "TikTok: access token expired", at: iso(now() - 5400_000) }] });
  if (path === "/admin/users") return ok(members.map((x, i) => ({ id: x.userId, name: x.name, email: x.email, status: "ACTIVE", isPlatformAdmin: i === 0, emailVerified: true, twoFactor: i === 0, workspaces: 1 + (i % 2), createdAt: iso(now() - (i + 3) * 86400_000 * 9) })));
  if (path === "/admin/workspaces") return ok([{ id: WS, name: "Kampot Kicks", slug: "kampot-kicks", members: 3, posts: posts.length, accounts: accounts.length, createdAt: iso(now() - 90 * 86400_000), plan: "pro" }, { id: "22222222-2222-4222-8222-222222222222", name: "Demo agency", slug: "demo-agency", members: 6, posts: 211, accounts: 12, createdAt: iso(now() - 40 * 86400_000), plan: "business" }]);
  if ((r = m(/^\/admin\/workspaces\/([^/]+)\/plan$/))) return ok({ workspaceId: r[1], plan: body.planCode });
  if (path === "/admin/reconciliation") return ok([{ jobId: "job_7740", status: "NEEDS_RECONCILIATION", phase: "fb_post_started", providerContainerId: null, lastError: "Timed out waiting for Facebook's response", attempts: 2, createdAt: iso(now() - 7200_000), recovered: false, publishedAt: null, reconciledAt: null, providerPostId: null, workspaceId: WS, provider: "FACEBOOK", post: { id: posts[4]!.id, caption: posts[4]!.caption, status: "FAILED" }, profile: { id: accounts[0]!.profiles[1]!.id, name: "Kampot Kicks Café", providerProfileId: "104200000000002" } }]);
  if ((r = m(/^\/admin\/reconciliation\/([^/]+)\/recheck$/))) return ok({ jobId: r[1], reconciled: true, providerStatus: "published", status: "COMPLETED" });
  if (path === "/admin/settings" && method === "PUT") { Object.assign(settingsValues, body); return ok(settingsView()); }
  if (path === "/admin/settings") return ok(settingsView());
  if (path === "/admin/deployment") return ok({ apiUrl: "https://tools.adsadviser.com/v1", webUrl: "https://tools.adsadviser.com", callbacks: [{ provider: "Meta", field: "Valid OAuth Redirect URIs", url: "https://tools.adsadviser.com/v1/social/facebook/callback" }, { provider: "Google", field: "Authorized redirect URIs", url: "https://tools.adsadviser.com/v1/social/youtube/callback" }, { provider: "TikTok", field: "Redirect URI", url: "https://tools.adsadviser.com/v1/social/tiktok/callback" }], credentials: { meta: true, youtube: true, tiktok: false }, queue: { waiting: 2, active: 1, delayed: 14, failed: 3 }, warnings: ["TikTok client key is not set (demo)."], readiness: { ready: true, timestamp: iso(now()), checks: { database: { ok: true, ms: 3 }, redis: { ok: true, ms: 1 }, storage: { ok: true, ms: 22 }, worker: { ok: true, detail: "heartbeat 12 s ago" } } } });
  if (path === "/admin/deployment/storage-check") return ok({ ok: true, publicUrl: "https://tools.adsadviser.com/media/healthcheck.txt", upload: { ok: true, ms: 41 }, publicFetch: { ok: true, ms: 63, status: 200, contentType: "text/plain", bytesMatch: true }, cleanup: { ok: true, ms: 12 }, warnings: [], note: "Demo: no storage was contacted." });
  if (path === "/admin/deployment/test-alert") return ok({ sent: true });
  if (path === "/admin/settings/test-email") return ok({ sent: true });

  return method === "GET" ? ok([]) : ok({ ok: true });
}

function settingsView() {
  return __DEMO_SETTINGS__.map((s) => {
    const v = settingsValues[s.key] ?? "";
    return { key: s.key, group: s.group, secret: s.secret, configured: !!v, source: v ? "db" : "unset", value: s.secret ? (v ? "••••••••" : null) : v || null, hint: null };
  });
}

function adView(id: string) {
  const a = ads.get(id)!;
  const t = (now() - a.started) / 1000;
  const pp = a.spec.mode === "page_post";
  const steps = pp
    ? ["queued", "uploading image 1/3", "uploading video", "processing video", "creating the carousel", "finding the carousel post", "publishing to the Page"]
    : ["queued", "uploading image 1/3", "uploading video", "processing video", "creating the carousel", "creating the campaign", "creating the ad set", "creating the ad"];
  const i = Math.floor(t / 1.2);
  const done = i >= steps.length;
  return {
    id, status: done ? "CREATED" : i === 0 ? "QUEUED" : "PROCESSING", step: done ? (pp ? "published" : "done") : steps[i]!, error: null, name: a.spec.name || "Page carousel", cards: a.spec.cards.length, adAccountId: a.adAccountId, pageId: a.pageId,
    adId: done && !pp ? "120200000000001" : null, campaignId: !pp && i > 5 ? "120200000000002" : null, adSetId: !pp && i > 6 ? "120200000000003" : null, creativeId: i > 4 ? "120200000000004" : null,
    adsManagerUrl: done && !pp ? "https://adsmanager.facebook.com/" : null, createdAt: iso(a.started),
    mode: pp ? "page_post" : "ad", postId: done && pp ? "104200000000001_999" : null, postUrl: done && pp ? "https://www.facebook.com/" : null,
  };
}

/* ---------- fetch shim ---------- */
export function installDemoBackend(): void {
  const real = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(DEMO_API)) return real(input, init);
    const u = new URL(url);
    const path = u.pathname.replace(/^\/v1/, "");
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { /* keep */ } }
    await new Promise((r) => setTimeout(r, 120 + Math.random() * 180)); // feels like a network
    const res = await handle(method, path, u.searchParams, body).catch((e) => bad(String(e?.message ?? e), 500));
    return new Response(res.body === null ? null : JSON.stringify(res.body), { status: res.status, headers: { "Content-Type": "application/json" } });
  };
}
