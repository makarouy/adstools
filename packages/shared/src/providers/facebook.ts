/**
 * Facebook Graph API adapter (Pages).
 *
 * Dependency-free: uses the global fetch available in Node 22+. All functions
 * take explicit tokens/config so the same code runs in the API (OAuth, listing
 * Pages) and in the worker (publishing). Nothing here reads global state except
 * the Graph API version, which callers may override.
 *
 * The SaaS publishes cloud-to-cloud: media already lives in object storage and
 * is handed to Facebook as a public `file_url` / `url`, so the worker never
 * streams bytes. Hosts that block the facebookexternalhit crawler, and Meta CDN
 * (fbcdn) URLs, are rejected by Facebook.
 */

const DEFAULT_VERSION = process.env.FB_API_VERSION ?? "v26.0";
const GRAPH = (v: string) => `https://graph.facebook.com/${v}`;
const GRAPH_VIDEO = (v: string) => `https://graph-video.facebook.com/${v}`;
const LOGIN = (v: string) => `https://www.facebook.com/${v}/dialog/oauth`;

/** Permissions a user must grant for the core publishing feature set. */
export const FACEBOOK_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "pages_manage_engagement",
  "business_management",
  // Instagram content publishing (IG Business account linked to a Page):
  "instagram_basic",
  "instagram_content_publish",
];

export class FacebookError extends Error {
  readonly code: number | undefined;
  readonly subcode: number | undefined;
  retryable: boolean;
  /** HTTP status of the Graph response, when known. Lets callers tell a
   * definitive 4xx rejection (request not accepted) from a 5xx (the server may
   * have committed the operation before failing) without parsing messages. */
  httpStatus: number | undefined;
  constructor(message: string, code?: number, subcode?: number, httpStatus?: number) {
    super(message);
    this.name = "FacebookError";
    this.code = code;
    this.subcode = subcode;
    this.httpStatus = httpStatus;
    // Rate limiting and transient Graph errors are safe to retry later.
    this.retryable = code !== undefined && [1, 2, 4, 17, 32, 341, 613].includes(code);
  }
}

interface GraphErrorBody {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    error_user_msg?: string;
  };
}

function explain(body: GraphErrorBody | null, status: number): FacebookError {
  const e = body?.error;
  const said = e?.error_user_msg || e?.message || `Graph API error (HTTP ${status})`;
  return new FacebookError(said, e?.code, e?.error_subcode, status);
}

async function graph<T = Record<string, unknown>>(
  method: "GET" | "POST" | "DELETE",
  url: string,
  params: Record<string, string | number | undefined> = {},
  token?: string,
): Promise<T> {
  const u = new URL(url);
  const init: RequestInit = { method, signal: AbortSignal.timeout(120_000) };
  if (token) init.headers = { Authorization: `Bearer ${token}` };
  if (method === "GET") {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) u.searchParams.set(k, String(v));
    }
  } else {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) form.set(k, String(v));
    }
    init.body = form;
  }
  const res = await fetch(u, init);
  const body = (await res.json().catch(() => null)) as (T & GraphErrorBody) | null;
  if (!res.ok || !body || (body as GraphErrorBody).error) {
    throw explain(body as GraphErrorBody | null, res.status);
  }
  return body as T;
}

/* ----------------------------- OAuth ----------------------------- */

export function getLoginUrl(opts: {
  appId: string;
  redirectUri: string;
  state: string;
  scopes?: string[];
  /**
   * Re-ask for permissions the person previously declined. Without
   * auth_type=rerequest the login dialog silently skips declined permissions.
   */
  rerequest?: boolean;
  version?: string;
}): string {
  const v = opts.version ?? DEFAULT_VERSION;
  const u = new URL(LOGIN(v));
  u.searchParams.set("client_id", opts.appId);
  u.searchParams.set("redirect_uri", opts.redirectUri);
  u.searchParams.set("state", opts.state);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", (opts.scopes ?? FACEBOOK_SCOPES).join(","));
  if (opts.rerequest) u.searchParams.set("auth_type", "rerequest");
  return u.toString();
}

/** Each permission's status for this user token: "granted", "declined" or "expired". */
export async function getUserPermissions(
  userToken: string,
  version?: string,
): Promise<{ permission: string; status: string }[]> {
  const v = version ?? DEFAULT_VERSION;
  const r = await graph<{ data?: { permission: string; status: string }[] }>("GET", `${GRAPH(v)}/me/permissions`, {}, userToken);
  return r.data ?? [];
}

export async function exchangeCodeForToken(opts: {
  appId: string;
  appSecret: string;
  redirectUri: string;
  code: string;
  version?: string;
}): Promise<{ accessToken: string; expiresIn?: number }> {
  const v = opts.version ?? DEFAULT_VERSION;
  const r = await graph<{ access_token: string; expires_in?: number }>(
    "GET",
    `${GRAPH(v)}/oauth/access_token`,
    {
      client_id: opts.appId,
      client_secret: opts.appSecret,
      redirect_uri: opts.redirectUri,
      code: opts.code,
    },
  );
  return { accessToken: r.access_token, expiresIn: r.expires_in };
}

/** Swap a short-lived user token for a long-lived one (~60 days). */
export async function exchangeForLongLivedToken(opts: {
  appId: string;
  appSecret: string;
  userToken: string;
  version?: string;
}): Promise<{ accessToken: string; expiresIn?: number }> {
  const v = opts.version ?? DEFAULT_VERSION;
  const r = await graph<{ access_token: string; expires_in?: number }>(
    "GET",
    `${GRAPH(v)}/oauth/access_token`,
    {
      grant_type: "fb_exchange_token",
      client_id: opts.appId,
      client_secret: opts.appSecret,
      fb_exchange_token: opts.userToken,
    },
  );
  return { accessToken: r.access_token, expiresIn: r.expires_in };
}

export interface FacebookTokenDebug {
  isValid: boolean;
  scopes: string[];
  granularScopes: { scope: string; targetIds: string[] | null }[];
  expiresAt: number | null;
  dataAccessExpiresAt: number | null;
}

/** Inspect a user token using Meta's official debug_token edge. */
export async function debugAccessToken(opts: {
  appId: string;
  appSecret: string;
  inputToken: string;
  version?: string;
}): Promise<FacebookTokenDebug> {
  const appAccessToken = `${opts.appId}|${opts.appSecret}`;
  const response = await graph<{ data: {
    is_valid?: boolean;
    scopes?: string[];
    granular_scopes?: { scope: string; target_ids?: string[] | null }[];
    expires_at?: number;
    data_access_expires_at?: number;
  } }>(
    "GET",
    `${GRAPH(opts.version ?? DEFAULT_VERSION)}/debug_token`,
    { input_token: opts.inputToken, access_token: appAccessToken },
  );
  return {
    isValid: response.data.is_valid === true,
    scopes: response.data.scopes ?? [],
    granularScopes: (response.data.granular_scopes ?? []).map((item) => ({
      scope: item.scope,
      targetIds: item.target_ids ?? null,
    })),
    expiresAt: response.data.expires_at ?? null,
    dataAccessExpiresAt: response.data.data_access_expires_at ?? null,
  };
}

export interface FacebookUser {
  id: string;
  name: string;
}

export async function getMe(userToken: string, version?: string): Promise<FacebookUser> {
  const v = version ?? DEFAULT_VERSION;
  return graph<FacebookUser>("GET", `${GRAPH(v)}/me`, { fields: "id,name" }, userToken);
}

export interface FacebookPage {
  id: string;
  name: string;
  accessToken: string;
  /**
   * Page tasks the user holds (e.g. CREATE_CONTENT, MANAGE, MODERATE) as
   * returned by /me/accounts. `null` = Graph returned no tasks field (unknown),
   * which is different from an empty list (no tasks).
   */
  tasks: string[] | null;
  /** Linked Instagram professional account, if any (for IG publishing). */
  instagram?: { id: string; username: string };
}

/** Basic Page read with a Page token — proves the token still works for that Page. */
export async function getPage(pageId: string, pageToken: string, version?: string): Promise<{ id: string; name: string }> {
  const v = version ?? DEFAULT_VERSION;
  return graph<{ id: string; name: string }>("GET", `${GRAPH(v)}/${pageId}`, { fields: "id,name" }, pageToken);
}

/**
 * The Instagram professional account currently linked to a Page (Graph only
 * returns Business/Creator accounts in `instagram_business_account`), or null.
 */
export async function getPageInstagramAccount(
  pageId: string,
  pageToken: string,
  version?: string,
): Promise<{ id: string; username: string | null } | null> {
  const v = version ?? DEFAULT_VERSION;
  const r = await graph<{ instagram_business_account?: { id: string; username?: string } }>(
    "GET",
    `${GRAPH(v)}/${pageId}`,
    { fields: "instagram_business_account{id,username}" },
    pageToken,
  );
  const ig = r.instagram_business_account;
  return ig ? { id: ig.id, username: ig.username ?? null } : null;
}

/** List accessible Pages with their Page-level tasks. Publishing eligibility is decided from CREATE_CONTENT, not by hiding other accessible Pages. */
export async function getPages(userToken: string, version?: string): Promise<FacebookPage[]> {
  const v = version ?? DEFAULT_VERSION;
  const pages: FacebookPage[] = [];
  let after: string | undefined;
  do {
    const r = await graph<{
      data: {
        id: string;
        name: string;
        access_token?: string;
        tasks?: string[];
        instagram_business_account?: { id: string; username?: string };
      }[];
      paging?: { next?: string; cursors?: { after?: string } };
    }>(
      "GET",
      `${GRAPH(v)}/me/accounts`,
      { fields: "id,name,access_token,tasks,instagram_business_account{id,username}", limit: 100, after },
      userToken,
    );
    for (const p of r.data) {
      if (p.access_token) {
        pages.push({
          id: p.id,
          name: p.name,
          accessToken: p.access_token,
          tasks: p.tasks ?? null,
          instagram: p.instagram_business_account
            ? { id: p.instagram_business_account.id, username: p.instagram_business_account.username ?? p.instagram_business_account.id }
            : undefined,
        });
      }
    }
    after = r.paging?.next ? r.paging.cursors?.after : undefined;
  } while (after);
  return pages;
}

/* --------------------------- Publishing --------------------------- */

export type PublishKind =
  | "text"
  | "photos"
  | "video"
  | "reel"
  | "story"
  | "carousel";

export interface CarouselCard {
  link: string;
  picture: string;
  title?: string;
  description?: string;
}

/** Call-to-action button types Facebook accepts on link posts. */
export const CTA_TYPES = [
  "LEARN_MORE",
  "SHOP_NOW",
  "SIGN_UP",
  "CONTACT_US",
  "BOOK_TRAVEL",
  "DOWNLOAD",
] as const;
export type CtaType = (typeof CTA_TYPES)[number];

export interface PublishInput {
  kind: PublishKind;
  pageId: string;
  pageToken: string;
  caption?: string;
  title?: string;
  link?: string;
  /** Public URLs of media in object storage. */
  mediaUrls?: string[];
  /** Carousel cards (kind "carousel"). */
  cards?: CarouselCard[];
  /** Call-to-action button on a link post (kind "text" with a link). */
  cta?: CtaType;
  /** Unix seconds; when set, the post is scheduled instead of published now. */
  scheduledAt?: number;
  version?: string;
}

export interface PublishOutput {
  providerPostId: string;
  permalink?: string;
  /** Video id for native video/reel uploads (used to confirm processing). */
  videoId?: string;
}

function scheduleFields(scheduledAt?: number): Record<string, string | number> {
  if (!scheduledAt) return {};
  return { published: "false", scheduled_publish_time: scheduledAt };
}

/**
 * Publish one post to one Page. A non-FacebookError thrown by the network layer
 * after the request was sent is ambiguous (the post may exist) and must not be
 * retried blindly by the caller — see the worker's idempotency handling.
 */
export async function publish(input: PublishInput): Promise<PublishOutput> {
  const v = input.version ?? DEFAULT_VERSION;
  const token = input.pageToken;
  const media = input.mediaUrls ?? [];

  if (input.kind === "video") {
    const file = media[0];
    if (!file) throw new FacebookError("A video URL is required");
    const r = await graph<{ id: string }>(
      "POST",
      `${GRAPH_VIDEO(v)}/${input.pageId}/videos`,
      {
        file_url: file,
        title: input.title,
        description: input.caption,
        ...scheduleFields(input.scheduledAt),
      },
      token,
    );
    return { providerPostId: r.id, videoId: r.id };
  }

  if (input.kind === "reel") {
    const file = media[0];
    if (!file) throw new FacebookError("A video URL is required");
    const start = await graph<{ video_id: string }>(
      "POST",
      `${GRAPH(v)}/${input.pageId}/video_reels`,
      { upload_phase: "start" },
      token,
    );
    // Hosted upload: rupload accepts a file_url header. Do not send an
    // extra empty POST here; the start phase above already created the session.
    const up = await fetch(
      `https://rupload.facebook.com/video-upload/${v}/${start.video_id}`,
      {
        method: "POST",
        headers: { Authorization: `OAuth ${token}`, file_url: file },
        signal: AbortSignal.timeout(30 * 60_000),
      },
    );
    if (!up.ok) throw explain((await up.json().catch(() => null)) as GraphErrorBody, up.status);
    const r = await graph<{ post_id?: string }>(
      "POST",
      `${GRAPH(v)}/${input.pageId}/video_reels`,
      {
        upload_phase: "finish",
        video_id: start.video_id,
        description: input.caption,
        video_state: input.scheduledAt ? "SCHEDULED" : "PUBLISHED",
        scheduled_publish_time: input.scheduledAt,
      },
      token,
    );
    return { providerPostId: r.post_id ?? start.video_id, videoId: start.video_id };
  }

  if (input.kind === "photos") {
    if (!media.length) throw new FacebookError("At least one photo URL is required");
    if (media.length === 1) {
      const r = await graph<{ post_id?: string; id: string }>(
        "POST",
        `${GRAPH(v)}/${input.pageId}/photos`,
        { url: media[0], caption: input.caption, ...scheduleFields(input.scheduledAt) },
        token,
      );
      return { providerPostId: r.post_id ?? r.id };
    }
    const ids: string[] = [];
    for (const url of media) {
      const r = await graph<{ id: string }>(
        "POST",
        `${GRAPH(v)}/${input.pageId}/photos`,
        { url, published: "false", temporary: input.scheduledAt ? "true" : undefined },
        token,
      );
      ids.push(r.id);
    }
    const attached: Record<string, string> = {};
    ids.forEach((id, i) => {
      attached[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id });
    });
    const r = await graph<{ id: string }>(
      "POST",
      `${GRAPH(v)}/${input.pageId}/feed`,
      {
        message: input.caption,
        ...attached,
        ...scheduleFields(input.scheduledAt),
        ...(input.scheduledAt ? { unpublished_content_type: "SCHEDULED" } : {}),
      },
      token,
    );
    return { providerPostId: r.id };
  }

  if (input.kind === "story") {
    const file = media[0];
    if (!file) throw new FacebookError("A story needs one photo or video URL");
    const isVideo = /\.(mp4|mov|webm|m4v)(\?|$)/i.test(file);
    if (isVideo) {
      const start = await graph<{ video_id: string }>(
        "POST",
        `${GRAPH(v)}/${input.pageId}/video_stories`,
        { upload_phase: "start" },
        token,
      );
      const up = await fetch(
        `https://rupload.facebook.com/video-upload/${v}/${start.video_id}`,
        {
        method: "POST",
        headers: { Authorization: `OAuth ${token}`, file_url: file },
        signal: AbortSignal.timeout(30 * 60_000),
      },
      );
      if (!up.ok) throw explain((await up.json().catch(() => null)) as GraphErrorBody, up.status);
      const r = await graph<{ post_id?: string }>(
        "POST",
        `${GRAPH(v)}/${input.pageId}/video_stories`,
        { upload_phase: "finish", video_id: start.video_id },
        token,
      );
      return { providerPostId: r.post_id ?? start.video_id, videoId: start.video_id };
    }
    // photo story: upload unpublished photo, then /photo_stories
    const photo = await graph<{ id: string }>(
      "POST",
      `${GRAPH(v)}/${input.pageId}/photos`,
      { url: file, published: "false" },
      token,
    );
    const r = await graph<{ post_id?: string }>(
      "POST",
      `${GRAPH(v)}/${input.pageId}/photo_stories`,
      { photo_id: photo.id },
      token,
    );
    return { providerPostId: r.post_id ?? photo.id };
  }

  if (input.kind === "carousel") {
    const cards = input.cards ?? [];
    if (cards.length < 2 || cards.length > 5) {
      throw new FacebookError("A carousel needs 2 to 5 cards");
    }
    const r = await graph<{ id: string }>(
      "POST",
      `${GRAPH(v)}/${input.pageId}/feed`,
      {
        message: input.caption,
        link: input.link ?? cards[0]!.link,
        child_attachments: JSON.stringify(
          cards.map((c) => ({
            link: c.link,
            name: c.title,
            description: c.description,
            picture: c.picture,
          })),
        ),
        multi_share_end_card: "false",
        ...scheduleFields(input.scheduledAt),
      },
      token,
    );
    return { providerPostId: r.id };
  }

  // text / link (optionally with a call-to-action button)
  const fields: Record<string, string | number | undefined> = {
    message: input.caption,
    link: input.link,
    ...scheduleFields(input.scheduledAt),
  };
  if (input.kind === "text" && input.link && input.cta) {
    fields.call_to_action = JSON.stringify({
      type: input.cta,
      value: { link: input.link },
    });
  }
  const r = await graph<{ id: string }>(
    "POST",
    `${GRAPH(v)}/${input.pageId}/feed`,
    fields,
    token,
  );
  return { providerPostId: r.id };
}

/* --------------------- Engagement & management --------------------- */

/** Post a comment on a Page post or reply to a comment (pass the comment id). */
export async function comment(
  objectId: string,
  message: string,
  pageToken: string,
  version?: string,
): Promise<{ id: string }> {
  const v = version ?? DEFAULT_VERSION;
  return graph<{ id: string }>(
    "POST",
    `${GRAPH(v)}/${objectId}/comments`,
    { message },
    pageToken,
  );
}

export interface FacebookComment {
  id: string;
  message: string;
  fromId?: string;
  fromName?: string;
  createdTime: number;
}

/** Recent top-level comments across a Page's latest posts (for auto-reply). */
export async function recentComments(
  pageId: string,
  pageToken: string,
  version?: string,
): Promise<FacebookComment[]> {
  const v = version ?? DEFAULT_VERSION;
  const r = await graph<{
    data: {
      id: string;
      comments?: {
        data: {
          id: string;
          message?: string;
          from?: { id: string; name: string };
          created_time: string;
        }[];
      };
    }[];
  }>(
    "GET",
    `${GRAPH(v)}/${pageId}/published_posts`,
    {
      fields:
        "id,comments.filter(toplevel).order(reverse_chronological).limit(25){id,message,from,created_time}",
      limit: 10,
    },
    pageToken,
  );
  return r.data.flatMap((p) =>
    (p.comments?.data ?? []).map((c) => ({
      id: c.id,
      message: c.message ?? "",
      fromId: c.from?.id,
      fromName: c.from?.name,
      createdTime: Date.parse(c.created_time),
    })),
  );
}

export interface PagePostSummary {
  id: string;
  message: string;
  permalink?: string;
  time: number;
  scheduled: boolean;
}

/** List a Page's published or scheduled posts. */
export async function listPosts(
  pageId: string,
  pageToken: string,
  type: "published" | "scheduled",
  after?: string,
  version?: string,
): Promise<{ posts: PagePostSummary[]; after?: string }> {
  const v = version ?? DEFAULT_VERSION;
  const edge = type === "scheduled" ? "scheduled_posts" : "published_posts";
  const fields =
    type === "scheduled"
      ? "id,message,scheduled_publish_time,permalink_url"
      : "id,message,created_time,permalink_url";
  const r = await graph<{
    data: {
      id: string;
      message?: string;
      created_time?: string;
      scheduled_publish_time?: number;
      permalink_url?: string;
    }[];
    paging?: { next?: string; cursors?: { after?: string } };
  }>("GET", `${GRAPH(v)}/${pageId}/${edge}`, { fields, limit: 25, after }, pageToken);
  return {
    posts: r.data.map((p) => ({
      id: p.id,
      message: p.message ?? "",
      permalink: p.permalink_url,
      time: p.scheduled_publish_time
        ? p.scheduled_publish_time * 1000
        : p.created_time
          ? Date.parse(p.created_time)
          : 0,
      scheduled: type === "scheduled",
    })),
    after: r.paging?.next ? r.paging.cursors?.after : undefined,
  };
}

export async function deletePost(
  postId: string,
  pageToken: string,
  version?: string,
): Promise<void> {
  const v = version ?? DEFAULT_VERSION;
  await graph("DELETE", `${GRAPH(v)}/${postId}`, {}, pageToken);
}

export type VideoState = {
  /** ready = processed and published/scheduled; error = Facebook rejected it; pending = still working. */
  state: "ready" | "error" | "pending";
  videoStatus: string;
  errorMessage?: string;
  permalink?: string;
  createdTime?: string;
};

/** A video's processing status (videos and reels publish asynchronously). */
export async function getVideoStatus(
  videoId: string,
  pageToken: string,
  version?: string,
): Promise<VideoState> {
  const v = version ?? DEFAULT_VERSION;
  const r = await graph<{
    status?: {
      video_status?: string;
      processing_phase?: { status?: string; errors?: { message?: string }[] };
      uploading_phase?: { status?: string; errors?: { message?: string }[] };
      publishing_phase?: { status?: string; errors?: { message?: string }[] };
    };
    permalink_url?: string;
    created_time?: string;
  }>("GET", `${GRAPH(v)}/${videoId}`, { fields: "status,permalink_url,created_time" }, pageToken);
  const st = r.status ?? {};
  const vs = st.video_status ?? "unknown";
  const phases = [st.uploading_phase, st.processing_phase, st.publishing_phase];
  const phaseError = phases.find((p) => p?.status === "error");
  const errorMessage = phaseError?.errors?.map((e) => e.message).filter(Boolean).join("; ") || undefined;
  const state: VideoState["state"] =
    vs === "error" || vs === "expired" || phaseError ? "error" : vs === "ready" ? "ready" : "pending";
  return {
    state,
    videoStatus: vs,
    errorMessage: state === "error" ? errorMessage ?? `video status "${vs}"` : undefined,
    permalink: r.permalink_url ? new URL(r.permalink_url, "https://www.facebook.com").href : undefined,
    createdTime: r.created_time,
  };
}

/**
 * Find a video this Page uploaded since `sinceUnix` whose description/title
 * matches — used to resolve an upload whose result we never saw, instead of
 * re-uploading (Facebook does not de-duplicate uploads).
 */
export async function findRecentPageVideo(
  pageId: string,
  pageToken: string,
  opts: { sinceUnix: number; description?: string; title?: string },
  version?: string,
): Promise<{ id: string } | null> {
  const v = version ?? DEFAULT_VERSION;
  const norm = (x?: string) => (x ?? "").trim();
  const r = await graph<{ data?: { id: string; description?: string; title?: string; created_time?: string }[] }>(
    "GET",
    `${GRAPH(v)}/${pageId}/videos`,
    { fields: "id,description,title,created_time", type: "uploaded", since: opts.sinceUnix, limit: 50 },
    pageToken,
  );
  const hit = (r.data ?? []).find(
    (x) => norm(x.description) === norm(opts.description) && (!opts.title || norm(x.title) === norm(opts.title)),
  );
  return hit ? { id: hit.id } : null;
}

/**
 * Find a Page post created after `sinceUnix` whose message equals `message`
 * (trimmed). Used to resolve an unclear publish result instead of posting
 * again. Native-scheduled posts live in /scheduled_posts, not the feed. An empty
 * message can't be matched safely, so it always returns null.
 */
export async function findRecentPagePost(
  pageId: string,
  pageToken: string,
  opts: { sinceUnix: number; message?: string; scheduled?: boolean },
  version?: string,
): Promise<{ id: string; permalink?: string; createdTime?: string } | null> {
  const want = (opts.message ?? "").trim();
  if (!want) return null;
  const v = version ?? DEFAULT_VERSION;
  const r = await graph<{ data?: { id: string; message?: string; created_time?: string; permalink_url?: string }[] }>(
    "GET",
    `${GRAPH(v)}/${pageId}/${opts.scheduled ? "scheduled_posts" : "published_posts"}`,
    { fields: "id,message,created_time,permalink_url", since: opts.scheduled ? undefined : opts.sinceUnix, limit: 50 },
    pageToken,
  );
  const hit = (r.data ?? []).find((x) => (x.message ?? "").trim() === want &&
    (!x.created_time || Date.parse(x.created_time) / 1000 >= opts.sinceUnix));
  return hit ? { id: hit.id, permalink: hit.permalink_url, createdTime: hit.created_time } : null;
}

/* ----------------------------- Insights ----------------------------- */

/** Normalized engagement metrics for a published object. */
export interface PostInsights {
  impressions: number;
  likes: number;
  comments: number;
  shares: number;
}

/**
 * Fetch engagement metrics for a published Page post via the official Graph API
 * (object edges + post_impressions insight). Missing fields read as 0 — never
 * fabricated. The Page access token is required.
 */
export async function getPostInsights(
  postId: string,
  pageToken: string,
  version?: string,
): Promise<PostInsights> {
  const v = version ?? DEFAULT_VERSION;
  const r = await graph<{
    shares?: { count?: number };
    likes?: { summary?: { total_count?: number } };
    comments?: { summary?: { total_count?: number } };
    insights?: { data?: { name?: string; values?: { value?: number }[] }[] };
  }>(
    "GET",
    `${GRAPH(v)}/${postId}`,
    { fields: "shares,likes.summary(true),comments.summary(true),insights.metric(post_impressions)" },
    pageToken,
  );
  const impressionsRow = r.insights?.data?.find((d) => d.name === "post_impressions");
  return {
    impressions: impressionsRow?.values?.[0]?.value ?? 0,
    likes: r.likes?.summary?.total_count ?? 0,
    comments: r.comments?.summary?.total_count ?? 0,
    shares: r.shares?.count ?? 0,
  };
}
