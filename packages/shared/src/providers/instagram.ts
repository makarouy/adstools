/**
 * Instagram publishing adapter — Meta's official Instagram Graph API Content
 * Publishing (container → publish). No scraping, no browser automation, no
 * unofficial endpoints.
 *
 * Verified against developers.facebook.com/docs/instagram-platform/content-publishing:
 *  - Single media: POST /{ig-user-id}/media (image_url, or video_url+media_type)
 *    → container id; then POST /{ig-user-id}/media_publish (creation_id) → media id.
 *  - Carousel: one child container per item (is_carousel_item=true; images via
 *    image_url, videos via media_type=VIDEO + video_url) → a parent container
 *    (media_type=CAROUSEL, children=ids, caption) → publish. Up to 10 items,
 *    images and videos may be mixed.
 *  - Video containers process asynchronously: poll GET /{container}?fields=status_code
 *    until FINISHED before publishing.
 *  - Media must be a public URL (Meta fetches it). The Page access token of the
 *    Page linked to the IG professional account is used.
 */

import { FacebookError } from "./facebook";
import { validateCarousel } from "../carousel";

const DEFAULT_VERSION = process.env.FB_API_VERSION ?? "v26.0";
const GRAPH = (v: string) => `https://graph.facebook.com/${v}`;

// Subcodes Meta documents as permanent for this operation (do not retry).
const NON_RETRYABLE_SUBCODES = new Set([2207006, 2207009, 2207010, 2207024, 2207026, 2207032]);

interface GraphErrBody {
  error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string };
}

/** Error raised when the publish request's outcome is unknown (e.g. a network
 * timeout after the request was sent). Never retried blindly — reconciled. */
export class AmbiguousPublishError extends Error {
  readonly containerId: string | undefined;
  constructor(message: string, containerId?: string) {
    super(message);
    this.name = "AmbiguousPublishError";
    this.containerId = containerId;
  }
}

// Graph API error codes documented as rate limiting (not message-based):
//  4 app-level, 17 user-level, 32 page-level, 613 custom-rate — plus HTTP 429.
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);

function toError(body: GraphErrBody | null, status: number): FacebookError {
  const e = body?.error;
  const msg = e?.error_user_msg || e?.message || `Instagram API error (HTTP ${status})`;
  const err = new FacebookError(msg, e?.code, e?.error_subcode, status);
  // HTTP 429 (rate) and 5xx (server) are transient regardless of body code.
  if (status === 429 || status >= 500 || (e?.code && RATE_LIMIT_CODES.has(e.code))) {
    err.retryable = true;
  }
  if (e?.error_subcode && NON_RETRYABLE_SUBCODES.has(e.error_subcode)) {
    // These never succeed on immediate retry (e.g. publish limit).
    err.retryable = false;
  }
  return err;
}

/** Classify any thrown error into a handling strategy for the worker. */
export type Outcome = "permanent" | "retryable" | "ambiguous";
export function classifyPublishOutcome(err: unknown): Outcome {
  if (err instanceof AmbiguousPublishError) return "ambiguous";
  if (err instanceof FacebookError) return err.retryable ? "retryable" : "permanent";
  // Any provider error that carries a boolean `retryable` (e.g. YouTubeError)
  // is classified by that flag — type/field based, never by message text.
  if (err && typeof (err as { retryable?: unknown }).retryable === "boolean") {
    return (err as { retryable: boolean }).retryable ? "retryable" : "permanent";
  }
  // Unknown/network errors (fetch rejects, aborts) are transient but, if they
  // happen around the publish step, the caller treats them as ambiguous.
  return "retryable";
}

async function graph<T = Record<string, unknown>>(
  method: "GET" | "POST",
  url: string,
  params: Record<string, string | undefined>,
  token: string,
): Promise<T> {
  const u = new URL(url);
  const init: RequestInit = { method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(120_000) };
  if (method === "GET") {
    for (const [k, v] of Object.entries(params)) if (v !== undefined) u.searchParams.set(k, v);
  } else {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) form.set(k, v);
    init.body = form;
  }
  const res = await fetch(u, init);
  const body = (await res.json().catch(() => null)) as (T & GraphErrBody) | null;
  if (!res.ok || !body || (body as GraphErrBody).error) throw toError(body as GraphErrBody | null, res.status);
  return body as T;
}

export type IgKind = "photos" | "reel" | "video" | "story" | "carousel";
export type IgMediaType = "image" | "video";

export interface IgMediaItem {
  url: string;
  type: IgMediaType;
}

export interface IgPublishInput {
  kind: IgKind;
  igUserId: string;
  pageToken: string;
  caption?: string;
  items: IgMediaItem[];
  version?: string;
  /** Poll tuning (overridable for tests). */
  pollIntervalMs?: number;
  pollMaxAttempts?: number;
}

export interface IgPublishOutput {
  providerPostId: string;
  permalink?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Poll a container until it is FINISHED, or throw on ERROR/EXPIRED/timeout. */
async function waitForContainer(
  containerId: string,
  token: string,
  v: string,
  intervalMs: number,
  maxAttempts: number,
): Promise<void> {
  for (let i = 0; i < maxAttempts; i++) {
    const r = await graph<{ status_code?: string; status?: string }>(
      "GET",
      `${GRAPH(v)}/${containerId}`,
      { fields: "status_code" },
      token,
    );
    const code = r.status_code ?? r.status;
    if (code === "FINISHED") return;
    if (code === "ERROR" || code === "EXPIRED") {
      throw new FacebookError(`Instagram could not process a media item (${code}).`);
    }
    if (i < maxAttempts - 1) await sleep(intervalMs);
  }
  throw new FacebookError("Instagram media processing timed out. Try again.");
}

async function createContainer(
  igUserId: string,
  token: string,
  v: string,
  params: Record<string, string | undefined>,
): Promise<string> {
  const r = await graph<{ id: string }>("POST", `${GRAPH(v)}/${igUserId}/media`, params, token);
  if (!r.id) throw new FacebookError("Instagram did not return a media container id.");
  return r.id;
}

async function publishContainer(
  igUserId: string,
  token: string,
  v: string,
  creationId: string,
): Promise<string> {
  const r = await graph<{ id: string }>(
    "POST",
    `${GRAPH(v)}/${igUserId}/media_publish`,
    { creation_id: creationId },
    token,
  );
  if (!r.id) throw new FacebookError("Instagram did not confirm the publish.");
  return r.id;
}

async function permalinkOf(mediaId: string, token: string, v: string): Promise<string | undefined> {
  try {
    const r = await graph<{ permalink?: string }>("GET", `${GRAPH(v)}/${mediaId}`, { fields: "permalink" }, token);
    return r.permalink;
  } catch {
    return undefined;
  }
}

/** Current content-publishing rate-limit usage (carousel counts as one). */
export async function getPublishingLimit(
  igUserId: string,
  token: string,
  version?: string,
): Promise<{ quotaUsage: number; config?: Record<string, unknown> }> {
  const v = version ?? DEFAULT_VERSION;
  const r = await graph<{ data?: { quota_usage?: number; config?: Record<string, unknown> }[] }>(
    "GET",
    `${GRAPH(v)}/${igUserId}/content_publishing_limit`,
    { fields: "config,quota_usage" },
    token,
  );
  const row = r.data?.[0];
  return { quotaUsage: row?.quota_usage ?? 0, config: row?.config };
}

const HTTPS_RE = /^https:\/\//i;

/**
 * Validate an Instagram post BEFORE any Graph API call. Throws a FacebookError
 * (permanent) on any violation, so invalid media never reaches the network.
 */
export function assertInstagramPublishable(
  kind: IgKind,
  items: IgMediaItem[],
  opts: { allowInsecure?: boolean } = {},
): void {
  if (!items.length) throw new FacebookError("No media to publish.");
  const allowInsecure = opts.allowInsecure ?? process.env.ALLOW_INSECURE_MEDIA_URLS === "1";
  for (const it of items) {
    if (!it.url || (!allowInsecure && !HTTPS_RE.test(it.url))) {
      throw new FacebookError("Instagram requires publicly accessible HTTPS media URLs.");
    }
    if (it.type !== "image" && it.type !== "video") {
      throw new FacebookError("Unsupported media type for Instagram.");
    }
  }
  const asCarousel = kind === "carousel" || (kind === "photos" && items.length > 1);
  if (asCarousel) {
    const check = validateCarousel("instagram", items.map((i) => ({ type: i.type })));
    if (!check.ok) throw new FacebookError(check.errors.join(" "));
    return;
  }
  // Single-media shapes.
  if (items.length !== 1) throw new FacebookError("This post type takes exactly one media item.");
  const only = items[0]!;
  if ((kind === "reel" || kind === "video") && only.type !== "video") {
    throw new FacebookError("A reel requires a video.");
  }
  if (kind === "photos" && only.type !== "image") {
    throw new FacebookError("A single image post requires an image.");
  }
  // Stories accept image or video — no further type restriction.
}

/** Public: container processing status (status_code). */
export async function getContainerStatus(
  containerId: string,
  token: string,
  version?: string,
): Promise<string> {
  const v = version ?? DEFAULT_VERSION;
  const r = await graph<{ status_code?: string; status?: string }>(
    "GET",
    `${GRAPH(v)}/${containerId}`,
    { fields: "status_code" },
    token,
  );
  return r.status_code ?? r.status ?? "UNKNOWN";
}

/**
 * Build the exact /{ig-user-id}/media request parameters for a single-media
 * post, per media kind. Verified against Meta's Content Publishing docs:
 *   - Feed image     → { image_url, caption }                (no media_type)
 *   - Image Story    → { image_url, media_type: "STORIES" }  (no caption field)
 *   - Video Story    → { video_url, media_type: "STORIES" }  (no caption field)
 *   - Reel / video   → { video_url, media_type: "REELS", caption }
 * Stories do not accept a caption, so it is omitted for them.
 */
export function singleMediaParams(
  kind: IgKind,
  item: IgMediaItem,
  caption?: string,
): Record<string, string | undefined> {
  if (kind === "story") {
    return item.type === "image"
      ? { image_url: item.url, media_type: "STORIES" }
      : { video_url: item.url, media_type: "STORIES" };
  }
  if (item.type === "image") {
    // Regular feed image.
    return { image_url: item.url, caption };
  }
  // Reel or (legacy) video — both publish as a reel container.
  return { video_url: item.url, media_type: "REELS", caption };
}

/**
 * Create and finish the (parent) container for a post, returning its id. This
 * step is safely repeatable: it never publishes. The worker persists the
 * returned container id before calling publish, so an ambiguous publish can be
 * reconciled instead of re-published.
 */
export async function buildInstagramContainer(input: IgPublishInput): Promise<string> {
  const v = input.version ?? DEFAULT_VERSION;
  const token = input.pageToken;
  const ig = input.igUserId;
  const interval = input.pollIntervalMs ?? 6000;
  const attempts = input.pollMaxAttempts ?? 20;
  const { caption, items, kind } = input;
  assertInstagramPublishable(kind, items);
  const asCarousel = kind === "carousel" || (kind === "photos" && items.length > 1);

  if (asCarousel) {
    const childIds: string[] = [];
    for (const it of items) {
      const params =
        it.type === "image"
          ? { image_url: it.url, is_carousel_item: "true" }
          : { video_url: it.url, media_type: "VIDEO", is_carousel_item: "true" };
      const cid = await createContainer(ig, token, v, params);
      if (it.type === "video") await waitForContainer(cid, token, v, interval, attempts);
      childIds.push(cid);
    }
    const parent = await createContainer(ig, token, v, { media_type: "CAROUSEL", children: childIds.join(","), caption });
    await waitForContainer(parent, token, v, interval, attempts);
    return parent;
  }

  const only = items[0]!;
  const params = singleMediaParams(kind, only, caption);
  const container = await createContainer(ig, token, v, params);
  if (only.type === "video") await waitForContainer(container, token, v, interval, attempts);
  return container;
}

/**
 * Publish a prepared container. A clean FacebookError means the publish did NOT
 * happen (safe to classify by retryability). Any OTHER failure (network/abort)
 * is ambiguous — the request may have published — so it is surfaced as an
 * AmbiguousPublishError carrying the container id for reconciliation, never a
 * blind retry.
 */
export async function publishInstagramContainer(
  igUserId: string,
  token: string,
  containerId: string,
  version?: string,
): Promise<IgPublishOutput> {
  const v = version ?? DEFAULT_VERSION;
  let mediaId: string;
  try {
    mediaId = await publishContainer(igUserId, token, v, containerId);
  } catch (err) {
    if (err instanceof FacebookError) {
      // A 5xx means the server failed AFTER possibly committing the publish, so
      // the outcome is unknown → ambiguous (reconcile, never blind-retry). A
      // 4xx (incl. 429 rate limit) is a definitive rejection: the request was
      // NOT accepted, so the caller may safely retry the same container.
      if ((err.httpStatus ?? 0) >= 500) {
        throw new AmbiguousPublishError(
          `Instagram publish returned HTTP ${err.httpStatus}; outcome unknown.`,
          containerId,
        );
      }
      throw err; // definite API rejection (request not accepted)
    }
    throw new AmbiguousPublishError(
      `Instagram publish result is unknown: ${err instanceof Error ? err.message : "network error"}`,
      containerId,
    );
  }
  return { providerPostId: mediaId, permalink: await permalinkOf(mediaId, token, v) };
}

/**
 * One-shot publish (validate → build container → publish). Never returns
 * success unless media_publish confirmed a media id. The worker uses the split
 * functions above for duplicate-safe recovery.
 */
export async function publishInstagram(input: IgPublishInput): Promise<IgPublishOutput> {
  assertInstagramPublishable(input.kind, input.items);
  const container = await buildInstagramContainer(input);
  return publishInstagramContainer(input.igUserId, input.pageToken, container, input.version);
}

/* ----------------------------- Insights ----------------------------- */

/** Normalized metrics for a published Instagram media object. */
export interface MediaInsights {
  reach: number;
  likes: number;
  comments: number;
  saved: number;
}

/**
 * Fetch metrics for a published IG media object via the official Graph API.
 * `like_count`/`comments_count` are object fields; `reach`/`saved` come from the
 * insights edge. Missing values read as 0 — never fabricated.
 */
export async function getMediaInsights(
  mediaId: string,
  token: string,
  version?: string,
): Promise<MediaInsights> {
  const v = version ?? DEFAULT_VERSION;
  const fields = await graph<{ like_count?: number; comments_count?: number }>(
    "GET",
    `${GRAPH(v)}/${mediaId}`,
    { fields: "like_count,comments_count" },
    token,
  );
  let reach = 0;
  let saved = 0;
  try {
    const ins = await graph<{ data?: { name?: string; values?: { value?: number }[] }[] }>(
      "GET",
      `${GRAPH(v)}/${mediaId}/insights`,
      { metric: "reach,saved" },
      token,
    );
    for (const row of ins.data ?? []) {
      const value = row.values?.[0]?.value ?? 0;
      if (row.name === "reach") reach = value;
      if (row.name === "saved") saved = value;
    }
  } catch {
    // Some media types/accounts don't expose insights; leave reach/saved at 0.
  }
  return {
    reach,
    saved,
    likes: fields.like_count ?? 0,
    comments: fields.comments_count ?? 0,
  };
}
