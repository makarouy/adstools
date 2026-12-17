/**
 * YouTube publishing adapter — Google OAuth 2.0 + the official YouTube Data API
 * v3 (videos.insert, resumable upload). No scraping, no unofficial endpoints.
 *
 * Verified against developers.google.com/youtube/v3/docs/videos/insert and
 * developers.google.com/youtube/v3/guides/using_resumable_upload_protocol:
 *  - OAuth: accounts.google.com/o/oauth2/v2/auth (consent) → token exchange and
 *    refresh at oauth2.googleapis.com/token. Upload scope:
 *    https://www.googleapis.com/auth/youtube.upload (+ youtube.readonly to list
 *    the channel).
 *  - Resumable upload: POST .../upload/youtube/v3/videos?uploadType=resumable
 *    with the snippet+status JSON → the response's Location header is the
 *    session URL; PUT the bytes there → the final JSON carries the video id.
 *  - Scheduling is NATIVE: status.privacyStatus="private" + status.publishAt
 *    (RFC 3339) keeps the video private until that time. No worker delay.
 */

const OAUTH_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const OAUTH_TOKEN = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/youtube/v3";
const UPLOAD = "https://www.googleapis.com/upload/youtube/v3/videos";

export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
];

/** Error from the YouTube Data API. `retryable` drives the worker's backoff;
 * `httpStatus` lets callers tell a 5xx (uncertain) from a 4xx (definitive). */
export class YouTubeError extends Error {
  retryable: boolean;
  httpStatus: number | undefined;
  reason: string | undefined;
  constructor(message: string, httpStatus?: number, reason?: string) {
    super(message);
    this.name = "YouTubeError";
    this.httpStatus = httpStatus;
    this.reason = reason;
    // 5xx and 429 are transient; documented transient reasons too.
    const transientReasons = new Set(["backendError", "internalError", "rateLimitExceeded", "quotaExceeded"]);
    this.retryable =
      httpStatus === 429 || (httpStatus != null && httpStatus >= 500) ||
      (reason != null && transientReasons.has(reason));
  }
}

interface GoogleErrBody {
  /** API errors are an object; OAuth token-endpoint errors are a string code (e.g. "invalid_grant"). */
  error?: { message?: string; code?: number; errors?: { reason?: string }[]; status?: string } | string;
  error_description?: string;
}

function toError(body: GoogleErrBody | null, status: number): YouTubeError {
  if (typeof body?.error === "string") {
    return new YouTubeError(`${body.error}${body.error_description ? `: ${body.error_description}` : ""}`, status, body.error);
  }
  const e = body?.error;
  const reason = e?.errors?.[0]?.reason;
  const msg = e?.message || `YouTube API error (HTTP ${status})`;
  return new YouTubeError(msg, status, reason);
}

/* ----------------------------- OAuth ----------------------------- */

export function getLoginUrl(opts: { clientId: string; redirectUri: string; state: string; scopes?: string[]; loginHint?: string }): string {
  const u = new URL(OAUTH_AUTH);
  u.searchParams.set("client_id", opts.clientId);
  u.searchParams.set("redirect_uri", opts.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", (opts.scopes ?? YOUTUBE_SCOPES).join(" "));
  if (opts.loginHint) u.searchParams.set("login_hint", opts.loginHint);
  u.searchParams.set("access_type", "offline"); // request a refresh token
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("include_granted_scopes", "true");
  u.searchParams.set("state", opts.state);
  return u.toString();
}

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  scope?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenSet> {
  const res = await fetch(OAUTH_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => null)) as
    | { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string }
    | null;
  if (!res.ok || !body?.access_token) {
    throw toError(body as GoogleErrBody | null, res.status);
  }
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresIn: body.expires_in,
    scope: body.scope,
  };
}

export function exchangeCodeForToken(opts: {
  clientId: string; clientSecret: string; redirectUri: string; code: string;
}): Promise<TokenSet> {
  return tokenRequest({
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    redirect_uri: opts.redirectUri,
    grant_type: "authorization_code",
    code: opts.code,
  });
}

export function refreshAccessToken(opts: {
  clientId: string; clientSecret: string; refreshToken: string;
}): Promise<TokenSet> {
  return tokenRequest({
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
    grant_type: "refresh_token",
    refresh_token: opts.refreshToken,
  });
}

/* --------------------------- Channels --------------------------- */

export interface YouTubeChannel {
  id: string;
  title: string;
}

export async function getChannels(accessToken: string): Promise<YouTubeChannel[]> {
  const u = new URL(`${API}/channels`);
  u.searchParams.set("part", "snippet");
  u.searchParams.set("mine", "true");
  const res = await fetch(u, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => null)) as
    | ({ items?: { id: string; snippet?: { title?: string } }[] } & GoogleErrBody)
    | null;
  if (!res.ok || !body || body.error) throw toError(body as GoogleErrBody | null, res.status);
  return (body.items ?? []).map((c) => ({ id: c.id, title: c.snippet?.title ?? c.id }));
}

export interface ChannelStatus {
  id: string;
  title: string;
  /** Channels use "public" or "private". */
  privacyStatus: string | null;
  isLinked: boolean | null;
  /** allowed | eligible | disallowed | longUploadsUnspecified (non-owner requests). */
  longUploadsStatus: string | null;
  madeForKids: boolean | null;
}

/** channels.list(part=snippet,status) for one of the authorized user's channels; null if not accessible. */
export async function getChannelStatus(accessToken: string, channelId: string): Promise<ChannelStatus | null> {
  const u = new URL(`${API}/channels`);
  u.searchParams.set("part", "snippet,status");
  u.searchParams.set("mine", "true");
  const res = await fetch(u, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000) });
  const body = (await res.json().catch(() => null)) as
    | ({ items?: { id: string; snippet?: { title?: string }; status?: { privacyStatus?: string; isLinked?: boolean; longUploadsStatus?: string; madeForKids?: boolean } }[] } & GoogleErrBody)
    | null;
  if (!res.ok || !body || body.error) throw toError(body as GoogleErrBody | null, res.status);
  const c = (body.items ?? []).find((x) => x.id === channelId);
  if (!c) return null;
  return {
    id: c.id,
    title: c.snippet?.title ?? c.id,
    privacyStatus: c.status?.privacyStatus ?? null,
    isLinked: c.status?.isLinked ?? null,
    longUploadsStatus: c.status?.longUploadsStatus ?? null,
    madeForKids: c.status?.madeForKids ?? null,
  };
}

export interface VideoStatusInfo {
  privacyStatus: string | null;
  uploadStatus: string | null;
  failureReason: string | null;
  rejectionReason: string | null;
}

/** videos.list(part=status) for the owner's videos; missing ids are absent from the map. */
export async function getVideoStatuses(accessToken: string, videoIds: string[]): Promise<Map<string, VideoStatusInfo>> {
  const out = new Map<string, VideoStatusInfo>();
  if (!videoIds.length) return out;
  const u = new URL(`${API}/videos`);
  u.searchParams.set("part", "status");
  u.searchParams.set("id", videoIds.slice(0, 50).join(","));
  const res = await fetch(u, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000) });
  const body = (await res.json().catch(() => null)) as
    | ({ items?: { id: string; status?: { privacyStatus?: string; uploadStatus?: string; failureReason?: string; rejectionReason?: string } }[] } & GoogleErrBody)
    | null;
  if (!res.ok || !body || body.error) throw toError(body as GoogleErrBody | null, res.status);
  for (const v of body.items ?? []) {
    out.set(v.id, {
      privacyStatus: v.status?.privacyStatus ?? null,
      uploadStatus: v.status?.uploadStatus ?? null,
      failureReason: v.status?.failureReason ?? null,
      rejectionReason: v.status?.rejectionReason ?? null,
    });
  }
  return out;
}

/* --------------------------- Publishing --------------------------- */

export type YouTubePrivacy = "public" | "unlisted" | "private";

export interface YouTubeUploadInput {
  /** Called after YouTube opens the upload session, right before bytes are sent.
   * From this point a failure may still have created the video. */
  onSessionStarted?: () => Promise<void>;
  accessToken: string;
  title: string;
  description?: string;
  tags?: string[];
  privacy?: YouTubePrivacy;
  /** RFC-3339 time; when set, the video is scheduled (published privately until then). */
  publishAt?: string;
  /** How to obtain the video bytes. The worker provides a stream + size. */
  media: { body: BodyInit; contentType: string; contentLength?: number };
}

export interface YouTubeUploadOutput {
  providerPostId: string; // the YouTube video id
  permalink: string;
}

/** Build the videos.insert request metadata (snippet + status). */
export function buildVideoResource(input: {
  title: string; description?: string; tags?: string[]; privacy?: YouTubePrivacy; publishAt?: string;
}): { snippet: Record<string, unknown>; status: Record<string, unknown> } {
  const snippet: Record<string, unknown> = { title: input.title };
  if (input.description) snippet.description = input.description;
  if (input.tags?.length) snippet.tags = input.tags;
  const status: Record<string, unknown> = {};
  if (input.publishAt) {
    // Scheduled uploads MUST be private with a publishAt time.
    status.privacyStatus = "private";
    status.publishAt = input.publishAt;
  } else {
    status.privacyStatus = input.privacy ?? "public";
  }
  return { snippet, status };
}

/**
 * Upload a video via the resumable protocol and return its id. Two steps:
 *  1) POST metadata → session URL (Location header).
 *  2) PUT the bytes to the session URL → final video resource with the id.
 */
export async function publishVideo(input: YouTubeUploadInput): Promise<YouTubeUploadOutput> {
  if (!input.title?.trim()) throw new YouTubeError("A YouTube video requires a title.", 400, "invalidTitle");
  const resource = buildVideoResource(input);

  // Step 1 — start a resumable session.
  const startUrl = new URL(UPLOAD);
  startUrl.searchParams.set("uploadType", "resumable");
  startUrl.searchParams.set("part", "snippet,status");
  const startHeaders: Record<string, string> = {
    Authorization: `Bearer ${input.accessToken}`,
    "Content-Type": "application/json; charset=UTF-8",
    "X-Upload-Content-Type": input.media.contentType,
  };
  if (input.media.contentLength != null) {
    startHeaders["X-Upload-Content-Length"] = String(input.media.contentLength);
  }
  const startRes = await fetch(startUrl, {
    method: "POST",
    headers: startHeaders,
    body: JSON.stringify(resource),
    signal: AbortSignal.timeout(60_000),
  });
  if (!startRes.ok) {
    const body = (await startRes.json().catch(() => null)) as GoogleErrBody | null;
    throw toError(body, startRes.status);
  }
  const sessionUrl = startRes.headers.get("location") || startRes.headers.get("Location");
  if (!sessionUrl) throw new YouTubeError("YouTube did not return a resumable upload URL.", startRes.status);
  await input.onSessionStarted?.();

  // Step 2 — upload the bytes. A failure here is NOT auto-retried: the upload
  // may have partially/fully registered and YouTube has no container-style
  // reconciliation, so a blind retry could create a duplicate video. We fail
  // non-retryably and ask for a manual check instead.
  const putHeaders: Record<string, string> = { "Content-Type": input.media.contentType };
  if (input.media.contentLength != null) putHeaders["Content-Length"] = String(input.media.contentLength);
  let putRes: Response;
  try {
    putRes = await fetch(sessionUrl, {
      method: "PUT",
      headers: putHeaders,
      body: input.media.body,
      signal: AbortSignal.timeout(600_000),
      // Node fetch requires duplex for a streaming body.
      ...(isStream(input.media.body) ? { duplex: "half" } : {}),
    } as RequestInit);
  } catch (err) {
    const e = new YouTubeError(
      `YouTube upload did not complete cleanly: ${err instanceof Error ? err.message : "network error"}. Check the channel before retrying to avoid a duplicate.`,
      undefined,
      "uploadInterrupted",
    );
    e.retryable = false;
    throw e;
  }
  const putBody = (await putRes.json().catch(() => null)) as ({ id?: string } & GoogleErrBody) | null;
  if (!putRes.ok || !putBody || putBody.error || !putBody.id) {
    const e = toError(putBody as GoogleErrBody | null, putRes.status);
    e.retryable = false; // never blind-retry a byte upload
    throw e;
  }
  return { providerPostId: putBody.id, permalink: `https://www.youtube.com/watch?v=${putBody.id}` };
}

/** True when an upload error leaves it unclear whether the video was created. */
export function isAmbiguousUploadError(err: unknown): boolean {
  if (!(err instanceof YouTubeError)) return true; // network/abort around the upload
  return err.reason === "uploadInterrupted" || err.httpStatus === undefined || err.httpStatus >= 500;
}

/**
 * Find a video in the channel's uploads playlist added after `since` with this
 * exact title — resolves an unclear upload instead of uploading again.
 * playlistItems.list costs 1 quota unit (search.list would cost 100).
 */
export async function findRecentUpload(
  accessToken: string,
  opts: { since: Date; title: string },
): Promise<{ id: string } | null> {
  const ch = new URL(`${API}/channels`);
  ch.searchParams.set("part", "contentDetails");
  ch.searchParams.set("mine", "true");
  const chRes = await fetch(ch, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000) });
  const chBody = (await chRes.json().catch(() => null)) as
    | ({ items?: { contentDetails?: { relatedPlaylists?: { uploads?: string } } }[] } & GoogleErrBody)
    | null;
  if (!chRes.ok || !chBody || chBody.error) throw toError(chBody as GoogleErrBody | null, chRes.status);
  const uploads = chBody.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return null;
  const pl = new URL(`${API}/playlistItems`);
  pl.searchParams.set("part", "snippet,contentDetails");
  pl.searchParams.set("playlistId", uploads);
  pl.searchParams.set("maxResults", "25");
  const plRes = await fetch(pl, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(30_000) });
  const plBody = (await plRes.json().catch(() => null)) as
    | ({ items?: { snippet?: { title?: string; publishedAt?: string }; contentDetails?: { videoId?: string } }[] } & GoogleErrBody)
    | null;
  if (!plRes.ok || !plBody || plBody.error) throw toError(plBody as GoogleErrBody | null, plRes.status);
  const want = opts.title.trim();
  const hit = (plBody.items ?? []).find((i) =>
    (i.snippet?.title ?? "").trim() === want &&
    !!i.contentDetails?.videoId &&
    (!i.snippet?.publishedAt || Date.parse(i.snippet.publishedAt) >= opts.since.getTime()));
  return hit?.contentDetails?.videoId ? { id: hit.contentDetails.videoId } : null;
}

/** True for a streaming body (web ReadableStream or Node stream), which Node's
 * fetch requires `duplex: "half"` to send. Strings/Blobs/Buffers return false. */
function isStream(body: BodyInit): boolean {
  if (typeof body !== "object" || body === null) return false;
  const b = body as { getReader?: unknown; pipe?: unknown };
  return typeof b.getReader === "function" || typeof b.pipe === "function";
}

/** Classify a thrown error for the worker (mirrors the IG helper's contract). */
export function classifyYouTubeOutcome(err: unknown): "permanent" | "retryable" {
  if (err instanceof YouTubeError) return err.retryable ? "retryable" : "permanent";
  return "retryable"; // unknown/network → let BullMQ back off
}

/* ----------------------------- Insights ----------------------------- */

/** Normalized statistics for a published YouTube video. */
export interface VideoStats {
  views: number;
  likes: number;
  comments: number;
}

/**
 * Fetch public statistics for a video via the official Data API v3
 * (videos.list?part=statistics). Counts come back as strings and are parsed;
 * missing/hidden counts read as 0 — never fabricated.
 */
export async function getVideoStats(videoId: string, accessToken: string): Promise<VideoStats> {
  const u = new URL(`${API}/videos`);
  u.searchParams.set("part", "statistics");
  u.searchParams.set("id", videoId);
  const res = await fetch(u, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => null)) as
    | ({ items?: { statistics?: { viewCount?: string; likeCount?: string; commentCount?: string } }[] } & GoogleErrBody)
    | null;
  if (!res.ok || !body || body.error) throw toError(body as GoogleErrBody | null, res.status);
  const s = body.items?.[0]?.statistics ?? {};
  const n = (x?: string) => (x ? Number(x) || 0 : 0);
  return { views: n(s.viewCount), likes: n(s.likeCount), comments: n(s.commentCount) };
}
