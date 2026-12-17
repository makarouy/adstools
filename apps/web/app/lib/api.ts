"use client";
import { isVisibleProvider } from "./platforms";

// Browser API client. Tokens live in localStorage for this foundation; move to
// httpOnly cookies before production (noted in the README security checklist).
const API_BASE =
  process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/v1";

const ACCESS = "sf_access";
const REFRESH = "sf_refresh";
const WORKSPACE = "sf_workspace";

export const auth = {
  get access() {
    return typeof window === "undefined" ? null : localStorage.getItem(ACCESS);
  },
  get workspace() {
    return typeof window === "undefined" ? null : localStorage.getItem(WORKSPACE);
  },
  set workspace(id: string | null) {
    if (id) localStorage.setItem(WORKSPACE, id);
    else localStorage.removeItem(WORKSPACE);
  },
  save(tokens: { accessToken: string; refreshToken: string }) {
    localStorage.setItem(ACCESS, tokens.accessToken);
    localStorage.setItem(REFRESH, tokens.refreshToken);
  },
  clear() {
    [ACCESS, REFRESH, WORKSPACE].forEach((k) => localStorage.removeItem(k));
  },
};

/** Per-profile publishing eligibility (see apps/api/src/social/eligibility.ts). */
export type EligibilityCheck = { id: string; label: string; status: "pass" | "warn" | "fail" | "unknown"; detail: string; fix?: string; blocking?: boolean };
export type ImportStatus =
  | "checking_access" | "downloading" | "processing" | "uploading" | "completed"
  | "permission_required" | "connected_account_required" | "public_content_access_required"
  | "original_required" | "unavailable" | "canceled" | "failed";
export type PreviewFormat = {
  id: string; label: string; ext: string; mimeType: string; width: number | null; height: number | null; fps: number | null;
  bitrate: number | null; sizeBytes: number | null; estimatedSizeBytes: number | null; hasVideo: boolean; hasAudio: boolean;
};
export type ImportView = {
  id: string; status: string; importStatus: ImportStatus; stage: string | null;
  progress: { bytes: number; total: number | null; percent: number | null; speedBps: number | null; etaSec: number | null; part: number | null } | null;
  fileName: string; mimeType: string; sizeBytes: number; error: string | null;
  title: string | null; thumbnail: string | null; author: string | null; platform: string | null; sourceKind: string | null;
  sourceUrl: string | null; durationSec: number | null; format: string | null; authorizedVia: string | null;
  width: number | null; height: number | null; definition: string | null;
  needs: "permission" | "connected_account" | "public_content_access" | "original_file" | "unavailable" | null; retries: number; canRetry: boolean;
  canCancel: boolean; formatLabel: string | null; audioMerged: boolean; source: string | null;
  duplicateOf: { id: string; fileName: string } | null; url: string | null;
};
export type ImportPreview =
  | { input: string; valid: false; error: string }
  | {
    input: string; valid: true; normalizedUrl: string; kind: string; platform: string | null; cloud: string | null;
    mediaType: "video" | "image" | "unknown";
    access: "download" | "connected_account" | "page_public_content_access" | "platform_api" | "extractor" | "original_file" | "unavailable" | "none";
    requiresRightsConfirmation: boolean;
    source: string; sourceLabel: string; durationSec: number | null; definition: "hd" | "sd" | null; available: boolean | null;
    formats: PreviewFormat[]; defaultFormatId: string | null; resolvedFrom: string | null;
    label: string; reason: string | null; title: string | null; thumbnail: string | null; author: string | null;
    existing: { mediaAssetId: string; status: string } | null;
  };
export type OpsCheck = { ok: boolean; ms?: number; detail?: string };
export type Deployment = {
  apiUrl: string;
  webUrl: string | null;
  callbacks: { provider: string; field: string; url: string }[];
  credentials: { meta: boolean; youtube: boolean; tiktok: boolean };
  queue: Record<string, number> | null;
  warnings: string[];
  readiness: { ready: boolean; checks: Record<"database" | "redis" | "storage" | "worker", OpsCheck>; timestamp: string };
};
export type StorageCheck = {
  ok: boolean;
  publicUrl: string;
  upload: OpsCheck;
  publicFetch: OpsCheck & { status?: number; contentType?: string | null; bytesMatch?: boolean };
  cleanup: OpsCheck;
  warnings: string[];
  note: string;
};
export type Eligibility = { canPublish: boolean | null; checks: EligibilityCheck[]; checkedAt: string };

export class ApiError extends Error {}

// Access tokens live 15 minutes. When one expires, trade the refresh token for
// a new pair once (shared by all requests that failed at the same moment, since
// the API rotates refresh tokens) and retry. If that fails, the session is over.
let refreshing: Promise<boolean> | null = null;

function refreshSession(): Promise<boolean> {
  if (!refreshing) {
    refreshing = (async () => {
      const refreshToken = typeof window === "undefined" ? null : localStorage.getItem(REFRESH);
      if (!refreshToken) return false;
      try {
        const res = await fetch(`${API_BASE}/auth/refresh`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refreshToken }),
        });
        if (!res.ok) return false;
        auth.save(await res.json());
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

// Endpoints used without a session: a 401 there is an answer, not an expiry.
const SIGNED_OUT_PATHS = new Set([
  "/auth/login", "/auth/register", "/auth/refresh", "/auth/logout",
  "/auth/forgot-password", "/auth/reset-password", "/auth/verify-email",
]);

function endSession(): void {
  const workspace = auth.workspace;
  auth.clear();
  auth.workspace = workspace; // keep the last workspace for the next sign-in
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    window.location.href = "/login";
  }
}

async function request<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  if (auth.access) headers.set("Authorization", `Bearer ${auth.access}`);
  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (res.status === 401 && auth.access && !SIGNED_OUT_PATHS.has(path)) {
    if (!retried && (await refreshSession())) return request<T>(path, init, true);
    endSession();
    throw new ApiError("Your session ended. Please sign in again.");
  }
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body && (body.message || body.error)) || `Request failed (${res.status})`;
    throw new ApiError(Array.isArray(message) ? message.join(", ") : String(message));
  }
  return body as T;
}

export async function uploadToStorage(uploadUrl: string, file: File): Promise<void> {
  const res = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": file.type || "application/octet-stream" }, body: file });
  if (!res.ok) throw new ApiError(`Upload failed (${res.status})`);
}

export const api = {
  register: (data: { name: string; email: string; password: string }) =>
    request<{ accessToken: string; refreshToken: string }>("/auth/register", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  login: (data: { email: string; password: string; totp?: string }) =>
    request<{ accessToken: string; refreshToken: string }>("/auth/login", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  // account & security
  me: () =>
    request<{ id: string; name: string; email: string; emailVerified: boolean; twoFactorEnabled: boolean; backupCodesLeft: number }>(`/auth/me`),
  verifyEmail: (token: string) =>
    request<{ verified: boolean }>(`/auth/verify-email`, { method: "POST", body: JSON.stringify({ token }) }),
  resendVerification: () => request<{ sent: boolean }>(`/auth/resend-verification`, { method: "POST" }),
  forgotPassword: (email: string) =>
    request<{ ok: boolean }>(`/auth/forgot-password`, { method: "POST", body: JSON.stringify({ email }) }),
  resetPassword: (token: string, password: string) =>
    request<{ reset: boolean }>(`/auth/reset-password`, { method: "POST", body: JSON.stringify({ token, password }) }),
  twoFactorSetup: () => request<{ secret: string; otpauthUrl: string }>(`/auth/2fa/setup`, { method: "POST" }),
  twoFactorEnable: (code: string) =>
    request<{ enabled: boolean; backupCodes: string[] }>(`/auth/2fa/enable`, { method: "POST", body: JSON.stringify({ code }) }),
  twoFactorDisable: (code: string) =>
    request<{ disabled: boolean }>(`/auth/2fa/disable`, { method: "POST", body: JSON.stringify({ code }) }),
  twoFactorBackupCodes: (code: string) =>
    request<{ backupCodes: string[] }>(`/auth/2fa/backup-codes`, { method: "POST", body: JSON.stringify({ code }) }),
  listWorkspaces: () =>
    request<{ id: string; name: string; slug: string; role: string }[]>("/workspaces"),
  createWorkspace: (name: string) =>
    request<{ id: string }>("/workspaces", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  listAccounts: (ws: string) =>
    request<
      { id: string; provider: string; displayName: string; status: string; health: "connected" | "inactive" | "credentials_missing" | "expired" | "access_expired_refreshable" | "expiring_soon" | "expiry_unknown" | "no_profiles"; tokenExpiresAt: string | null; profiles: { id: string; name: string; type: string | null; providerProfileId?: string; eligibility: { canPublish: boolean | null; checkedAt: string | null; problems: string[] } | null }[] }[]
    >(`/social/workspaces/${ws}/accounts`),
  /** What the screens list: only the platforms shown in this app (lib/platforms.ts). */
  listVisibleAccounts: (ws: string) => api.listAccounts(ws).then((list) => list.filter((a) => isVisibleProvider(a.provider))),
  connectFacebook: (ws: string) =>
    request<{ authorizeUrl: string }>(`/social/workspaces/${ws}/facebook/connect`, {
      method: "POST",
    }),
  connectYouTube: (ws: string) =>
    request<{ authorizeUrl: string }>(`/social/workspaces/${ws}/youtube/connect`, {
      method: "POST",
    }),
  connectTikTok: (ws: string) =>
    request<{ authorizeUrl: string }>(`/social/workspaces/${ws}/tiktok/connect`, {
      method: "POST",
    }),
  reconsentAccount: (ws: string, accountId: string) =>
    request<{ authorizeUrl: string }>(`/social/workspaces/${ws}/accounts/${accountId}/reconsent`, { method: "POST" }),
  accountDiagnostics: (ws: string, accountId: string) =>
    request<{
      accountId: string; provider: string; connectionStatus: string;
      tokenValidity: "valid" | "invalid" | "unknown";
      grantedScopes: string[]; requiredScopes: string[]; missingScopes: string[]; declinedScopes: string[]; canReconsent: boolean;
      scopesCheckedAt: string | null; diagnosticError: string | null; note: string;
      granularScopes: { scope: string; targetIds: string[] | null }[];
      profiles: { id: string; name: string; type: string; pageTasks: string[] | null; canCreateContent: boolean | null; metaTargetedScopes: string[]; metaScopesApplyingToAllTargets: string[]; eligibility: Eligibility | null }[];
    }>(`/social/workspaces/${ws}/accounts/${accountId}/diagnostics`),
  disconnectAccount: (ws: string, accountId: string) =>
    request<{ ok: true }>(`/social/workspaces/${ws}/accounts/${accountId}`, {
      method: "DELETE",
    }),
  /** Step 1 of removing a connected account: emails a confirmation link. Nothing changes yet. */
  requestAccountRemoval: (ws: string, accountId: string) =>
    request<{ sentTo: string; accounts: string[] }>(`/social/workspaces/${ws}/accounts/${accountId}/removal`, { method: "POST" }),
  describeAccountRemoval: (token: string) =>
    request<{ accountName: string; provider: string; expiresAt: string }>(`/social/account-removal/describe`, { method: "POST", body: JSON.stringify({ token }) }),
  confirmAccountRemoval: (token: string) =>
    request<{ removed: string[]; keptForHistory: number }>(`/social/account-removal/confirm`, { method: "POST", body: JSON.stringify({ token }) }),
  // carousel ads (Meta Marketing API, created PAUSED)
  adsSetup: (ws: string) => request<AdsSetup>(`/workspaces/${ws}/ads/setup`),
  createCarouselAd: (ws: string, data: CreateCarouselAdInput) =>
    request<AdCreationView & { warnings: string[]; currency: string }>(`/workspaces/${ws}/ads/carousel`, { method: "POST", body: JSON.stringify(data) }),
  getAdCreation: (ws: string, id: string) => request<AdCreationView>(`/workspaces/${ws}/ads/creations/${id}`),
  listAdCreations: (ws: string) => request<{ items: AdCreationView[] }>(`/workspaces/${ws}/ads/creations`),
  createPost: (ws: string, data: unknown) =>
    request<{ id: string; status: string; targets: number }>(`/workspaces/${ws}/posts`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  // media
  createUpload: (ws: string, data: { fileName: string; mimeType: string; sizeBytes: number }) =>
    request<{ mediaAssetId: string; uploadUrl: string; method: string }>(`/workspaces/${ws}/media/uploads`, {
      method: "POST",
      body: JSON.stringify(data),
    }),
  finalizeUpload: (ws: string, mediaAssetId: string) =>
    request<{ id: string; status: string }>(`/workspaces/${ws}/media/finalize`, {
      method: "POST",
      body: JSON.stringify({ mediaAssetId }),
    }),
  listMedia: (ws: string) =>
    request<{ id: string; fileName: string; mimeType: string; sizeBytes: number; status: string; source: string; thumbnail: string | null; url: string | null; durationSec: number | null; error: string | null; createdAt: string }[]>(
      `/workspaces/${ws}/media`),
  deleteMedia: (ws: string, id: string) =>
    request(`/workspaces/${ws}/media/${id}`, { method: "DELETE" }),
  // url import
  createImport: (ws: string, url: string, opts: { formatId?: string; rightsConfirmed?: boolean } = {}) =>
    request<{ mediaAssetId: string; duplicate: boolean; kind: string; platform: string | null; cloud: string | null; label: string; downloadable: boolean; reason: string | null; access: string }>(
      `/workspaces/${ws}/media/imports`, { method: "POST", body: JSON.stringify({ url, ...opts }) }),
  getImport: (ws: string, id: string) =>
    request<ImportView>(`/workspaces/${ws}/media/imports/${id}`),
  previewImports: (ws: string, urls: string[]) =>
    request<{ items: ImportPreview[] }>(`/workspaces/${ws}/media/imports/preview`, { method: "POST", body: JSON.stringify({ urls }) }),
  createImports: (ws: string, urls: string[], formats: Record<string, string> = {}, rightsConfirmed = false) =>
    request<{ items: ({ input: string; ok: true; mediaAssetId: string; duplicate: boolean } | { input: string; ok: false; error: string })[] }>(
      `/workspaces/${ws}/media/imports/batch`, { method: "POST", body: JSON.stringify({ urls, formats, rightsConfirmed }) }),
  cancelImport: (ws: string, id: string) =>
    request<ImportView>(`/workspaces/${ws}/media/imports/${id}/cancel`, { method: "POST" }),
  getImports: (ws: string, ids: string[]) =>
    request<{ items: ImportView[] }>(`/workspaces/${ws}/media/imports?ids=${ids.map(encodeURIComponent).join(",")}`),
  retryImport: (ws: string, id: string) =>
    request<ImportView>(`/workspaces/${ws}/media/imports/${id}/retry`, { method: "POST" }),
    // provider-side post management
  providerPosts: (ws: string, profileId: string, type: string, after?: string) =>
    request<{ posts: { id: string; message: string; permalink?: string; time: number; scheduled: boolean }[]; after?: string }>(
      `/workspaces/${ws}/profiles/${profileId}/provider-posts?type=${type}${after ? "&after=" + encodeURIComponent(after) : ""}`,
    ),
  deleteProviderPosts: (ws: string, profileId: string, postIds: string[]) =>
    request<{ deleted: number; failed: { id: string; error: string }[] }>(
      `/workspaces/${ws}/profiles/${profileId}/provider-posts/delete`,
      { method: "POST", body: JSON.stringify({ postIds }) },
    ),
  // engagement
  listRules: (ws: string) =>
    request<{ id: string; page: string; keywords: string[]; replyText: string; mentionAuthor: boolean; delaySeconds: number; enabled: boolean; replyCount: number; lastError: string | null }[]>(
      `/workspaces/${ws}/engagement/rules`,
    ),
  createRule: (ws: string, data: unknown) =>
    request(`/workspaces/${ws}/engagement/rules`, { method: "POST", body: JSON.stringify(data) }),
  toggleRule: (ws: string, id: string) =>
    request(`/workspaces/${ws}/engagement/rules/${id}/toggle`, { method: "POST" }),
  deleteRule: (ws: string, id: string) =>
    request(`/workspaces/${ws}/engagement/rules/${id}`, { method: "DELETE" }),
  // billing
  plans: () => request<{ code: string; name: string; priceCents: number; interval: string; features: { key: string; limit: number | null }[] }[]>(`/billing/plans`),
  checkout: (ws: string, planCode: string) =>
    request<{ url: string }>(`/billing/workspaces/${ws}/checkout`, { method: "POST", body: JSON.stringify({ planCode }) }).catch((e) => { throw e; }),
  /** Filters: q, profileId, kind, status (comma list), from/to (unix s), before (ISO), limit. */
  listPosts: (ws: string, filter: Record<string, string | number | undefined> = {}) => {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => [k, String(v)]));
    return request<PostView[]>(`/workspaces/${ws}/posts${q.size ? `?${q}` : ""}`);
  },
  getPost: (ws: string, id: string) => request<PostView>(`/workspaces/${ws}/posts/${id}`),
  updatePost: (ws: string, id: string, data: { caption?: string; link?: string | null; title?: string | null; firstComment?: string | null }) =>
    request<PostView>(`/workspaces/${ws}/posts/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  publishDraft: (ws: string, id: string, scheduledAt?: number) =>
    request<{ id: string; status: string }>(`/workspaces/${ws}/posts/${id}/publish`, { method: "POST", body: JSON.stringify(scheduledAt ? { scheduledAt } : {}) }),
  duplicatePost: (ws: string, id: string) =>
    request<{ id: string; status: string }>(`/workspaces/${ws}/posts/${id}/duplicate`, { method: "POST" }),
  retryPost: (ws: string, id: string) =>
    request<{ id: string; retried: number }>(`/workspaces/${ws}/posts/${id}/retry`, { method: "POST" }),
  // calendar
  calendar: (ws: string, from: number, to: number) =>
    request<{
      from: number; to: number;
      items: {
        postId: string; caption: string | null; kind: string; status: string;
        scheduledFor: number; scheduled: boolean;
        targets: { provider: string; profile: string; status: string; jobStatus: string | null }[];
      }[];
    }>(`/workspaces/${ws}/calendar?from=${from}&to=${to}`),
  rescheduleCalendarPost: (ws: string, postId: string, scheduledAt: number) =>
    request<{ id: string; status: string; scheduledAt: number }>(
      `/workspaces/${ws}/calendar/posts/${postId}/schedule`,
      { method: "PATCH", body: JSON.stringify({ scheduledAt }) },
    ),
  cancelCalendarPost: (ws: string, postId: string) =>
    request<{ id: string; status: string }>(
      `/workspaces/${ws}/calendar/posts/${postId}/cancel`,
      { method: "POST" },
    ),
  // analytics
  analytics: (ws: string) =>
    request<{
      totals: Record<string, number>;
      analyticsEnabled: boolean;
      rows: { postId: string; caption: string | null; provider: string; profile: string; metrics: Record<string, number>; fetchedAt: string | null }[];
    }>(`/workspaces/${ws}/analytics`),
  refreshAnalytics: (ws: string) =>
    request<{ refreshed: number; failed: number; failures: { postTargetId: string; error: string }[] }>(
      `/workspaces/${ws}/analytics/refresh`, { method: "POST" },
    ),
  analyticsTrends: (ws: string) =>
    request<{ days: string[]; series: { metric: string; points: { date: string; value: number }[] }[] }>(
      `/workspaces/${ws}/analytics/trends`),
  // members & invites
  listMembers: (ws: string) =>
    request<{ userId: string; name: string; email: string; role: string; isOwner: boolean }[]>(`/workspaces/${ws}/members`),
  listInvites: (ws: string) =>
    request<{ id: string; email: string; role: string; expiresAt: string; createdAt: string }[]>(`/workspaces/${ws}/invites`),
  invite: (ws: string, email: string, role: string) =>
    request<{ id: string; email: string; role: string }>(`/workspaces/${ws}/invites`, { method: "POST", body: JSON.stringify({ email, role }) }),
  revokeInvite: (ws: string, id: string) =>
    request(`/workspaces/${ws}/invites/${id}/revoke`, { method: "POST" }),
  changeRole: (ws: string, userId: string, role: string) =>
    request(`/workspaces/${ws}/members/${userId}`, { method: "PATCH", body: JSON.stringify({ role }) }),
  removeMember: (ws: string, userId: string) =>
    request(`/workspaces/${ws}/members/${userId}`, { method: "DELETE" }),
  acceptInvite: (token: string) =>
    request<{ workspaceId: string; role: string }>(`/invites/accept`, { method: "POST", body: JSON.stringify({ token }) }),
  // admin (platform operators)
  isAdmin: () => request<{ admin: boolean }>(`/admin/access`).then((r) => !!r.admin).catch(() => false),
  adminOverview: () =>
    request<{
      totals: { users: number; workspaces: number; posts: number; payingCustomers: number; revenueCents: number };
      queue: Record<string, number>;
      needsReconciliation: number;
      recentFailures: { id: string; error: string | null; at: string }[];
    }>(`/admin/overview`),
  adminUsers: () =>
    request<{ id: string; name: string; email: string; status: string; isPlatformAdmin: boolean; emailVerified: boolean; twoFactor: boolean; workspaces: number; createdAt: string }[]>(`/admin/users`),
  adminWorkspaces: () =>
    request<{ id: string; name: string; slug: string; members: number; posts: number; accounts: number; createdAt: string; plan: string }[]>(`/admin/workspaces`),
  adminSetWorkspacePlan: (workspaceId: string, planCode: string) =>
    request<{ workspaceId: string; plan: string }>(`/admin/workspaces/${workspaceId}/plan`, { method: "PUT", body: JSON.stringify({ planCode }) }),
  adminReconciliation: () =>
    request<{
      jobId: string; status: string; phase: string | null; providerContainerId: string | null;
      lastError: string | null; attempts: number; createdAt: string; recovered: boolean;
      publishedAt: string | null; reconciledAt: string | null; providerPostId: string | null;
      workspaceId: string; provider: string;
      post: { id: string; caption: string | null; status: string };
      profile: { id: string; name: string; providerProfileId: string };
    }[]>(`/admin/reconciliation`),
  adminReconciliationRecheck: (jobId: string) =>
    request<{ jobId: string; reconciled: boolean; providerStatus: string; status: string; alreadyRecovered?: boolean }>(
      `/admin/reconciliation/${jobId}/recheck`, { method: "POST" }),
  adminSettings: () =>
    request<{ key: string; group: string; secret: boolean; configured: boolean; source: "db" | "env" | "unset"; value: string | null; hint: string | null }[]>(`/admin/settings`),
  adminSettingsSave: (values: Record<string, string>) =>
    request<{ key: string; group: string; secret: boolean; configured: boolean; source: "db" | "env" | "unset"; value: string | null; hint: string | null }[]>(
      `/admin/settings`, { method: "PUT", body: JSON.stringify(values) }),
  adminDeployment: () => request<Deployment>(`/admin/deployment`),
  adminStorageCheck: () => request<StorageCheck>(`/admin/deployment/storage-check`, { method: "POST" }),
  adminTestAlert: () => request<{ sent: boolean; error?: string }>(`/admin/deployment/test-alert`, { method: "POST" }),
  adminTestEmail: (to: string) =>
    request<{ sent: boolean; error?: string }>(`/admin/settings/test-email`, { method: "POST", body: JSON.stringify({ to }) }),
  // billing gateway
  checkoutWith: (ws: string, planCode: string, gateway: string) =>
    request<{ url?: string; endpoint?: string; fields?: Record<string, string> }>(
      `/billing/workspaces/${ws}/checkout?gateway=${gateway}`, { method: "POST", body: JSON.stringify({ planCode }) }),
};


export interface CtaOption { type: string; label: string; labelKm: string }
export interface AdsSetup {
  ctas: CtaOption[];
  pagePostCtas: CtaOption[];
  limits: { minCards: number; maxCards: number; headlineMax: number; headlineRecommended: number; descriptionMax: number; descriptionRecommended: number; primaryTextMax: number; primaryTextRecommended: number };
  adsPermissionEnabled: boolean;
  accounts: {
    socialAccountId: string; name: string; hasAdsPermission: boolean;
    pages: { profileId: string; pageId: string; name: string }[];
    adAccounts: { id: string; name: string; currency: string; status: number }[] | null;
    error: string | null;
  }[];
}
export interface CreateCarouselAdInput {
  socialAccountId: string; pageProfileId: string; adAccountId: string;
  spec: {
    mode?: "ad" | "page_post";
    name: string; primaryText: string; link: string; autoOrder: boolean; endCard: boolean;
    dailyBudget?: number; countries?: string[]; ageMin?: number; ageMax?: number;
    cards: { mediaAssetId: string; headline: string; description?: string; link: string; cta: string }[];
  };
}
export interface AdCreationView {
  id: string; status: "QUEUED" | "PROCESSING" | "CREATED" | "FAILED"; step: string | null; error: string | null;
  name: string; cards: number; adAccountId: string; pageId: string;
  adId: string | null; campaignId: string | null; adSetId: string | null; creativeId: string | null;
  adsManagerUrl: string | null; createdAt: string;
  mode: "ad" | "page_post"; postId: string | null; postUrl: string | null;
}

/** One post as the Posts list and detail show it: every Page has its own result. */
export type PostView = {
  id: string; status: string; caption: string | null; kind: string | null; link: string | null; title: string | null; firstComment: string | null;
  scheduledAt: number | null; createdAt: string; updatedAt: string; targetCount: number; mediaCount: number;
  canEdit: boolean; canCancel: boolean; canPublish: boolean; canRetry: boolean;
  targets: {
    id: string; profileId: string; profile: string; provider: string; status: string; jobStatus: string | null; error: string | null; attempts: number;
    providerPostId: string | null; permalink: string | null; publishedAt: string | null; canRetry: boolean; needsReconciliation: boolean;
  }[];
};
