/**
 * TikTok publishing adapter — official OAuth v2 + Content Posting API
 * (Direct Post, FILE_UPLOAD). No scraping, no unofficial endpoints.
 *
 * Verified against developers.tiktok.com/doc:
 *  - OAuth: authorize at www.tiktok.com/v2/auth/authorize/, token exchange and
 *    refresh at open.tiktokapis.com/v2/oauth/token/. Returns access_token,
 *    refresh_token, expires_in, open_id, scope.
 *  - Creator: GET /v2/user/info/?fields=open_id,display_name.
 *  - Publish: POST /v2/post/publish/video/init/ with source FILE_UPLOAD
 *    (video_size, chunk_size, total_chunk_count) → { publish_id, upload_url };
 *    PUT the bytes to upload_url with a Content-Range; then poll
 *    /v2/post/publish/status/fetch/ until PUBLISH_COMPLETE or FAILED.
 *  - No native scheduled-publish time → scheduled posts are worker-delayed.
 *  - Unaudited apps can only post privately (SELF_ONLY); we default to that.
 */

const AUTH = "https://www.tiktok.com/v2/auth/authorize/";
const TOKEN = "https://open.tiktokapis.com/v2/oauth/token/";
const API = "https://open.tiktokapis.com/v2";

export const TIKTOK_SCOPES = ["user.info.basic", "video.publish"];

export class TikTokError extends Error {
  retryable: boolean;
  httpStatus: number | undefined;
  code: string | undefined;
  constructor(message: string, httpStatus?: number, code?: string) {
    super(message);
    this.name = "TikTokError";
    this.httpStatus = httpStatus;
    this.code = code;
    const transient = new Set(["rate_limit_exceeded", "internal_error"]);
    this.retryable =
      httpStatus === 429 || (httpStatus != null && httpStatus >= 500) || (code != null && transient.has(code));
  }
}

interface TikTokEnvelope<T> {
  data?: T;
  error?: { code?: string; message?: string; log_id?: string };
}

/** Plain-language text for TikTok's documented posting restrictions. */
const KNOWN_CODES: Record<string, string> = {
  unaudited_client_can_only_post_to_private_accounts:
    "TikTok only lets apps that haven't passed its audit post to private accounts. Set the TikTok account to private, or complete TikTok's Content Posting API audit.",
  spam_risk_too_many_posts: "This TikTok account reached TikTok's daily limit for API posts. Try again later.",
  spam_risk_user_banned_from_posting: "TikTok has banned this account from making new posts.",
  reached_active_user_cap: "The app reached TikTok's daily limit of active posting users. Try again tomorrow.",
  scope_not_authorized: "The TikTok connection doesn't include video.publish. Refresh permissions and approve it.",
  access_token_invalid: "TikTok rejected the access token. Reconnect the account.",
};

/** Error text always ends with TikTok's code, so stored errors stay searchable. */
function tiktokErrorText(code: string | undefined, message: string | undefined, status: number): string {
  const text = (code && KNOWN_CODES[code]) || message || `TikTok API error (HTTP ${status})`;
  return code && code !== "ok" ? `${text} (${code})` : text;
}

function checkError<T>(body: TikTokEnvelope<T> | null, status: number): T {
  const code = body?.error?.code;
  if (!body || (code && code !== "ok") || status >= 400) {
    throw new TikTokError(tiktokErrorText(code, body?.error?.message, status), status, code);
  }
  return (body.data ?? {}) as T;
}

/* ----------------------------- OAuth ----------------------------- */

export function getLoginUrl(opts: { clientKey: string; redirectUri: string; state: string; scopes?: string[] }): string {
  const u = new URL(AUTH);
  u.searchParams.set("client_key", opts.clientKey);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", (opts.scopes ?? TIKTOK_SCOPES).join(","));
  u.searchParams.set("redirect_uri", opts.redirectUri);
  u.searchParams.set("state", opts.state);
  return u.toString();
}

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  openId?: string;
  scope?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => null)) as
    | { access_token?: string; refresh_token?: string; expires_in?: number; open_id?: string; scope?: string; error?: string; error_description?: string }
    | null;
  if (!res.ok || !body?.access_token) {
    throw new TikTokError(body?.error_description || body?.error || `TikTok token error (HTTP ${res.status})`, res.status, body?.error);
  }
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresIn: body.expires_in,
    openId: body.open_id,
    scope: body.scope,
  };
}

export function exchangeCodeForToken(opts: {
  clientKey: string; clientSecret: string; redirectUri: string; code: string;
}): Promise<TokenSet> {
  return tokenRequest({
    client_key: opts.clientKey,
    client_secret: opts.clientSecret,
    grant_type: "authorization_code",
    redirect_uri: opts.redirectUri,
    code: opts.code,
  });
}

export function refreshAccessToken(opts: {
  clientKey: string; clientSecret: string; refreshToken: string;
}): Promise<TokenSet> {
  return tokenRequest({
    client_key: opts.clientKey,
    client_secret: opts.clientSecret,
    grant_type: "refresh_token",
    refresh_token: opts.refreshToken,
  });
}

/* --------------------------- Creator --------------------------- */

export interface TikTokCreator {
  openId: string;
  displayName: string;
}

export async function getCreatorInfo(accessToken: string): Promise<TikTokCreator> {
  const u = new URL(`${API}/user/info/`);
  u.searchParams.set("fields", "open_id,display_name");
  const res = await fetch(u, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000) });
  const body = (await res.json().catch(() => null)) as TikTokEnvelope<{ user?: { open_id?: string; display_name?: string } }> | null;
  const data = checkError(body, res.status);
  return { openId: data.user?.open_id ?? "", displayName: data.user?.display_name ?? "TikTok" };
}

/** Content Posting API creator_info (POST /v2/post/publish/creator_info/query/, scope video.publish). */
export interface TikTokPostingInfo {
  username: string | null;
  nickname: string | null;
  /** Public accounts: PUBLIC_TO_EVERYONE / MUTUAL_FOLLOW_FRIENDS / SELF_ONLY; private: FOLLOWER_OF_CREATOR / MUTUAL_FOLLOW_FRIENDS / SELF_ONLY. */
  privacyLevelOptions: string[];
  commentDisabled: boolean | null;
  duetDisabled: boolean | null;
  stitchDisabled: boolean | null;
  maxVideoPostDurationSec: number | null;
}

export async function queryCreatorPostingInfo(accessToken: string): Promise<TikTokPostingInfo> {
  const res = await fetch(`${API}/post/publish/creator_info/query/`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=UTF-8" },
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => null)) as TikTokEnvelope<{
    creator_username?: string; creator_nickname?: string; privacy_level_options?: string[];
    comment_disabled?: boolean; duet_disabled?: boolean; stitch_disabled?: boolean; max_video_post_duration_sec?: number;
  }> | null;
  const d = checkError(body, res.status);
  return {
    username: d.creator_username ?? null,
    nickname: d.creator_nickname ?? null,
    privacyLevelOptions: d.privacy_level_options ?? [],
    commentDisabled: d.comment_disabled ?? null,
    duetDisabled: d.duet_disabled ?? null,
    stitchDisabled: d.stitch_disabled ?? null,
    maxVideoPostDurationSec: d.max_video_post_duration_sec ?? null,
  };
}

/* --------------------------- Publishing --------------------------- */

export type TikTokPrivacy = "SELF_ONLY" | "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "FOLLOWER_OF_CREATOR";

export interface TikTokPublishInput {
  /** Called with TikTok's publish_id right after init, before bytes are sent.
   * Persist it: from here on the post may complete even if this call fails. */
  onInit?: (publishId: string) => Promise<void>;
  accessToken: string;
  title?: string;
  privacy?: TikTokPrivacy;
  media: { body: BodyInit; contentType: string; contentLength: number };
  pollIntervalMs?: number;
  pollMaxAttempts?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function postJson<T>(path: string, token: string, body: unknown): Promise<TikTokEnvelope<T>> {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const json = (await res.json().catch(() => null)) as TikTokEnvelope<T> | null;
  // Surface HTTP-level failures through checkError below by attaching status.
  if (!res.ok) throw new TikTokError(tiktokErrorText(json?.error?.code, json?.error?.message, res.status), res.status, json?.error?.code);
  return json ?? {};
}

export interface TikTokPublishOutput {
  providerPostId: string; // TikTok publish_id
  postId?: string; // the public video id, when TikTok returns one (for analytics)
}

/**
 * Publish a video: init a FILE_UPLOAD, PUT the bytes, then poll until complete.
 * A failure AFTER the upload begins is non-retryable (TikTok may have created
 * the post; a blind retry could duplicate it) — surfaced for a manual check.
 */
export async function publishVideo(input: TikTokPublishInput): Promise<TikTokPublishOutput> {
  const token = input.accessToken;
  const size = input.media.contentLength;
  if (!size || size <= 0) throw new TikTokError("A video size is required to upload to TikTok.", 400, "invalid_size");

  // Step 1 — init (safe to retry; no post exists yet).
  const init = checkError(
    await postJson<{ publish_id?: string; upload_url?: string }>("/post/publish/video/init/", token, {
      post_info: { title: input.title ?? "", privacy_level: input.privacy ?? "SELF_ONLY" },
      source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: size, total_chunk_count: 1 },
    }),
    200,
  );
  if (!init.publish_id || !init.upload_url) throw new TikTokError("TikTok did not return an upload URL.", 200, "no_upload_url");
  await input.onInit?.(init.publish_id);

  // Step 2 — upload the bytes (single chunk). Non-retryable on failure.
  try {
    const putRes = await fetch(init.upload_url, {
      method: "PUT",
      headers: {
        "Content-Type": input.media.contentType,
        "Content-Length": String(size),
        "Content-Range": `bytes 0-${size - 1}/${size}`,
      },
      body: input.media.body,
      signal: AbortSignal.timeout(600_000),
      ...(isStream(input.media.body) ? { duplex: "half" } : {}),
    } as RequestInit);
    if (!putRes.ok) {
      const e = new TikTokError(`TikTok upload failed (HTTP ${putRes.status}). Check your TikTok before retrying.`, putRes.status);
      e.retryable = false;
      throw e;
    }
  } catch (err) {
    if (err instanceof TikTokError) throw err;
    const e = new TikTokError(
      `TikTok upload did not complete: ${err instanceof Error ? err.message : "network error"}. Check your TikTok before retrying to avoid a duplicate.`,
    );
    e.retryable = false;
    throw e;
  }

  // Step 3 — poll status until terminal.
  const interval = input.pollIntervalMs ?? 3000;
  const attempts = input.pollMaxAttempts ?? 20;
  for (let i = 0; i < attempts; i++) {
    const st = await getPublishStatus(token, init.publish_id);
    if (st.state === "complete") return { providerPostId: init.publish_id, postId: st.postId };
    if (st.state === "failed") {
      const e = new TikTokError(`TikTok rejected the post: ${st.failReason ?? "unknown"}.`, 200, "publish_failed");
      e.retryable = false;
      throw e;
    }
    if (i < attempts - 1) await sleep(interval);
  }
  // Still processing after the budget — uncertain; don't retry blindly.
  const e = new TikTokError("TikTok is still processing the upload. Check your TikTok before retrying.", 200, "processing_timeout");
  e.retryable = false;
  throw e;
}

export interface TikTokPublishStatus {
  /** complete = PUBLISH_COMPLETE or SEND_TO_USER_INBOX; failed = FAILED; processing = anything else. */
  state: "complete" | "failed" | "processing";
  raw: string;
  failReason?: string;
  postId?: string;
}

/** POST /v2/post/publish/status/fetch/ for one publish_id. */
export async function getPublishStatus(accessToken: string, publishId: string): Promise<TikTokPublishStatus> {
  const st = checkError(
    await postJson<{ status?: string; fail_reason?: string; publicaly_available_post_id?: (string | number)[] }>(
      "/post/publish/status/fetch/", accessToken, { publish_id: publishId },
    ),
    200,
  );
  const raw = st.status ?? "UNKNOWN";
  const postId = st.publicaly_available_post_id?.[0];
  return {
    state: raw === "PUBLISH_COMPLETE" || raw === "SEND_TO_USER_INBOX" ? "complete" : raw === "FAILED" ? "failed" : "processing",
    raw,
    failReason: st.fail_reason,
    postId: postId != null ? String(postId) : undefined,
  };
}

function isStream(body: BodyInit): boolean {
  if (typeof body !== "object" || body === null) return false;
  const b = body as { getReader?: unknown; pipe?: unknown };
  return typeof b.getReader === "function" || typeof b.pipe === "function";
}

export function classifyTikTokOutcome(err: unknown): "permanent" | "retryable" {
  if (err instanceof TikTokError) return err.retryable ? "retryable" : "permanent";
  return "retryable";
}

/* ----------------------------- Insights ----------------------------- */

export interface TikTokVideoStats {
  views: number;
  likes: number;
  comments: number;
  shares: number;
}

/**
 * Fetch public statistics for owned videos via the official Display API
 * (/v2/video/query/). Requires the video.list scope and audited access; counts
 * read as 0 when hidden — never fabricated.
 */
export async function getVideoStats(accessToken: string, videoId: string): Promise<TikTokVideoStats> {
  const u = new URL(`${API}/video/query/`);
  u.searchParams.set("fields", "id,like_count,comment_count,share_count,view_count");
  const res = await fetch(u, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ filters: { video_ids: [videoId] } }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => null)) as TikTokEnvelope<{ videos?: { view_count?: number; like_count?: number; comment_count?: number; share_count?: number }[] }> | null;
  const data = checkError(body, res.status);
  const v = data.videos?.[0] ?? {};
  return {
    views: v.view_count ?? 0,
    likes: v.like_count ?? 0,
    comments: v.comment_count ?? 0,
    shares: v.share_count ?? 0,
  };
}
