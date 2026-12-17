/**
 * Carousel ad creation (Meta Marketing API), always as PAUSED.
 *
 * Steps, each saved to AdCreation.result so a retry resumes and never
 * creates a second campaign/ad set/ad:
 *   1. media: images → /act_<id>/adimages (hash); videos → /act_<id>/advideos
 *      (Meta fetches our public media URL), then wait until Meta says ready.
 *      Video cards get our own poster frame as the thumbnail when we have one.
 *   2. creative: object_story_spec.link_data.child_attachments (one per card,
 *      each with its own headline, description, link and button).
 *   3. campaign: OUTCOME_TRAFFIC, campaign daily budget, PAUSED.
 *   4. ad set: website link clicks, countries + ages, PAUSED.
 *   5. ad: the creative in the ad set, PAUSED.
 * Nothing is spent until someone turns the campaign on in Ads Manager.
 * Tokens are never logged.
 */
import type { Prisma, PrismaClient } from "@socialflow/database";
import { adsManagerUrl, currencyOffset, decryptSecret, mediaPublicUrl, presign, s3ConfigFromEnv, type CarouselAdSpec } from "@socialflow/shared";

const GRAPH = () => `https://graph.facebook.com/${process.env.FB_API_VERSION ?? "v26.0"}`;
const VIDEO_READY_TIMEOUT_MS = () => Number(process.env.AD_VIDEO_READY_TIMEOUT_MS ?? 20 * 60_000);
const EU = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"]);

export class GraphError extends Error {
  constructor(message: string, readonly code?: number, readonly subcode?: number, readonly httpStatus?: number, readonly transient = false) {
    super(message);
  }
}

/** A failure retrying won't fix (permission, invalid parameter): fail the creation at once. */
export class PermanentAdError extends Error {}

export interface AdsDeps {
  graphGet(path: string, params: Record<string, string>, token: string): Promise<any>;
  graphPost(path: string, form: Record<string, string>, token: string): Promise<any>;
  /** The stored object's bytes (images, to upload to /adimages). */
  readObject(objectKey: string): Promise<Buffer>;
  /** URL Meta can fetch the video from. */
  mediaUrl(objectKey: string): string;
  sleep(ms: number): Promise<void>;
}

async function graphCall(method: "GET" | "POST", path: string, params: Record<string, string>, token: string): Promise<any> {
  const u = new URL(`${GRAPH()}/${path.replace(/^\//, "")}`);
  const init: RequestInit = { method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(120_000) };
  if (method === "GET") for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  else init.body = new URLSearchParams(params);
  let res: Response;
  try {
    res = await fetch(u, init);
  } catch (e) {
    throw new GraphError(`Couldn't reach Meta (${e instanceof Error ? e.message : "network error"}).`, undefined, undefined, undefined, true);
  }
  const body = (await res.json().catch(() => null)) as { error?: { message?: string; code?: number; error_subcode?: number; error_user_title?: string; error_user_msg?: string; is_transient?: boolean } } | null;
  if (!res.ok || !body || body.error) {
    const e = body?.error;
    // Meta's user-facing explanation is the most useful message; fall back to the technical one.
    const msg = [e?.error_user_title, e?.error_user_msg].filter(Boolean).join(": ") || e?.message || `Meta returned HTTP ${res.status}`;
    throw new GraphError(msg, e?.code, e?.error_subcode, res.status, e?.is_transient === true || res.status >= 500 || e?.code === 1 || e?.code === 2 || e?.code === 4 || e?.code === 17 || e?.code === 613);
  }
  return body;
}

export const defaultAdsDeps: AdsDeps = {
  graphGet: (p, params, t) => graphCall("GET", p, params, t),
  graphPost: (p, form, t) => graphCall("POST", p, form, t),
  async readObject(objectKey) {
    const res = await fetch(presign(s3ConfigFromEnv(), "GET", objectKey, 300), { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`Couldn't read the stored file (HTTP ${res.status}).`);
    return Buffer.from(await res.arrayBuffer());
  },
  mediaUrl: (k) => mediaPublicUrl(k),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** Plain-language reasons for the Graph errors people actually hit when creating ads. */
export function explainGraphError(err: unknown): Error {
  if (!(err instanceof GraphError)) return err instanceof Error ? err : new Error(String(err));
  if (err.transient) return err;
  if (err.code === 200 || err.code === 10 || err.code === 294 || err.code === 190) {
    return new PermanentAdError(
      `Meta refused: ${err.message}. The Facebook account needs the ads_management permission (an admin enables it in Admin → Integrations → Meta scopes, then refresh the account's permissions) and an Advertiser role on this ad account and Page.`,
    );
  }
  return new PermanentAdError(`Meta refused: ${err.message}`);
}

type Result = {
  media?: Record<string, { imageHash?: string; videoId?: string; thumbHash?: string; picture?: string }>;
  creativeId?: string;
  campaignId?: string;
  adSetId?: string;
  adId?: string;
  adsManagerUrl?: string;
  currency?: string;
  /** page_post mode: the Page post Meta made for the carousel, and its public link once published. */
  postId?: string;
  postUrl?: string;
};

export async function processAdCreation(
  prisma: PrismaClient,
  id: string,
  deps: AdsDeps = defaultAdsDeps,
  retry: { attemptsMade: number; maxAttempts: number } = { attemptsMade: 0, maxAttempts: 1 },
): Promise<{ status: string }> {
  const row = await prisma.adCreation.findUnique({ where: { id } });
  if (!row) return { status: "missing" };
  if (row.status === "CREATED" || row.status === "FAILED") return { status: "skipped" };
  const spec = row.spec as unknown as CarouselAdSpec;
  const result: Result = { ...((row.result ?? {}) as Result) };
  result.media ??= {};
  const act = row.adAccountId.startsWith("act_") ? row.adAccountId : `act_${row.adAccountId}`;
  const save = async (step: string) => {
    await prisma.adCreation.update({ where: { id }, data: { status: "PROCESSING", step, result: result as Prisma.InputJsonValue, error: null } });
  };

  try {
    await save("checking");
    const account = await prisma.socialAccount.findFirst({ where: { id: row.socialAccountId, workspaceId: row.workspaceId, provider: "FACEBOOK", status: "ACTIVE" } });
    if (!account?.tokenCiphertext) throw new PermanentAdError("The Facebook account used for this ad is no longer connected. Reconnect it and try again.");
    const token = decryptSecret(account.tokenCiphertext);

    // Ad account currency → budget in minor units.
    if (!result.currency) {
      const acc = await deps.graphGet(act, { fields: "currency,account_status" }, token).catch((e) => { throw explainGraphError(e); });
      if (acc.account_status !== undefined && acc.account_status !== 1) {
        throw new PermanentAdError(`This ad account isn't active (Meta status ${acc.account_status}). Fix it in Ads Manager → Account settings, then try again.`);
      }
      result.currency = String(acc.currency ?? "USD");
    }

    // 1. media
    const assets = await prisma.mediaAsset.findMany({ where: { id: { in: spec.cards.map((c) => c.mediaAssetId) }, workspaceId: row.workspaceId, status: "READY" } });
    const byId = new Map(assets.map((a) => [a.id, a]));
    for (const [i, card] of spec.cards.entries()) {
      const a = byId.get(card.mediaAssetId);
      if (!a?.objectKey) throw new PermanentAdError(`Card ${i + 1}: its media is missing or not ready.`);
      const done = result.media[a.id];
      if (a.mimeType.startsWith("image/")) {
        if (done?.imageHash) continue;
        await save(`uploading image ${i + 1}/${spec.cards.length}`);
        const hash = await uploadImage(deps, act, await deps.readObject(a.objectKey), a.fileName, token);
        result.media[a.id] = { imageHash: hash };
      } else if (a.mimeType.startsWith("video/")) {
        let videoId = done?.videoId;
        if (!videoId) {
          await save(`uploading video ${i + 1}/${spec.cards.length}`);
          const v = await deps.graphPost(`${act}/advideos`, { file_url: deps.mediaUrl(a.objectKey), name: a.fileName.slice(0, 100) }, token).catch((e) => { throw explainGraphError(e); });
          videoId = String(v.id);
          result.media[a.id] = { videoId };
          await save(`processing video ${i + 1}/${spec.cards.length}`);
        }
        await waitForVideo(deps, videoId, token);
        const m = result.media[a.id]!;
        if (!m.thumbHash && !m.picture) {
          const thumbKey = (a.metadata as { thumbnailKey?: string } | null)?.thumbnailKey;
          if (thumbKey) {
            m.thumbHash = await uploadImage(deps, act, await deps.readObject(thumbKey), `${a.fileName}.jpg`, token);
          } else {
            const t = await deps.graphGet(`${videoId}/thumbnails`, {}, token).catch(() => ({ data: [] }));
            const list = (t.data ?? []) as { uri?: string; is_preferred?: boolean }[];
            const pick = list.find((x) => x.is_preferred) ?? list[0];
            if (!pick?.uri) throw new PermanentAdError(`Card ${i + 1}: Meta made no thumbnail for the video yet. Try again in a few minutes.`);
            m.picture = pick.uri;
          }
        }
      } else {
        throw new PermanentAdError(`Card ${i + 1}: only images and videos can be used.`);
      }
      await save(`media ${i + 1}/${spec.cards.length} ready`);
    }

    // 2. creative
    if (!result.creativeId) {
      await save("creating the carousel");
      const child_attachments = spec.cards.map((c) => {
        const a = byId.get(c.mediaAssetId)!;
        const m = result.media![a.id]!;
        return {
          link: c.link,
          name: c.headline,
          ...(c.description ? { description: c.description } : {}),
          ...(m.videoId ? { video_id: m.videoId, ...(m.thumbHash ? { image_hash: m.thumbHash } : { picture: m.picture }) } : { image_hash: m.imageHash }),
          call_to_action: c.cta === "NO_BUTTON" ? { type: "NO_BUTTON" }
            // Follow / Like Page always point at the posting Page itself.
            : c.cta === "FOLLOW_PAGE" || c.cta === "LIKE_PAGE" ? { type: c.cta, value: { page: row.pageId } }
              : { type: c.cta, value: { link: c.link } },
        };
      });
      const creative = await deps.graphPost(`${act}/adcreatives`, {
        name: `${spec.name || "Page carousel"} — creative`.slice(0, 100),
        object_story_spec: JSON.stringify({
          page_id: row.pageId,
          link_data: {
            link: spec.link,
            message: spec.primaryText,
            child_attachments,
            multi_share_optimized: spec.autoOrder,
            multi_share_end_card: spec.endCard,
          },
        }),
      }, token).catch((e) => { throw explainGraphError(e); });
      result.creativeId = String(creative.id);
      await save("carousel created");
    }

    // Page post mode: no campaign, ad set or ad — publish the carousel's Page post instead.
    if (spec.mode === "page_post") {
      await publishCarouselPost(prisma, row, result, deps, token, save);
      await prisma.adCreation.update({ where: { id }, data: { status: "CREATED", step: "published", result: result as Prisma.InputJsonValue, error: null } });
      return { status: "published" };
    }

    // 3. campaign (budget at campaign level: Advantage campaign budget)
    if (!result.campaignId) {
      await save("creating the campaign");
      const c = await deps.graphPost(`${act}/campaigns`, {
        name: spec.name.slice(0, 200),
        objective: "OUTCOME_TRAFFIC",
        status: "PAUSED",
        special_ad_categories: "[]",
        buying_type: "AUCTION",
        bid_strategy: "LOWEST_COST_WITHOUT_CAP",
        daily_budget: String(Math.round(spec.dailyBudget * currencyOffset(result.currency!))),
      }, token).catch((e) => { throw explainGraphError(e); });
      result.campaignId = String(c.id);
      await save("campaign created");
    }

    // 4. ad set
    if (!result.adSetId) {
      await save("creating the ad set");
      const eu = spec.countries.some((c) => EU.has(c));
      const page = eu ? await deps.graphGet(row.pageId, { fields: "name" }, token).catch(() => ({ name: "" })) : null;
      const s = await deps.graphPost(`${act}/adsets`, {
        name: `${spec.name} — ad set`.slice(0, 200),
        campaign_id: result.campaignId!,
        status: "PAUSED",
        billing_event: "IMPRESSIONS",
        optimization_goal: "LINK_CLICKS",
        destination_type: "WEBSITE",
        targeting: JSON.stringify({
          geo_locations: { countries: spec.countries },
          age_min: spec.ageMin,
          age_max: spec.ageMax,
          targeting_automation: { advantage_audience: 0 },
        }),
        // EU Digital Services Act: who benefits from and who pays for the ad.
        ...(eu && page?.name ? { dsa_beneficiary: page.name, dsa_payor: page.name } : {}),
      }, token).catch((e) => { throw explainGraphError(e); });
      result.adSetId = String(s.id);
      await save("ad set created");
    }

    // 5. ad
    if (!result.adId) {
      await save("creating the ad");
      const ad = await deps.graphPost(`${act}/ads`, {
        name: spec.name.slice(0, 200),
        adset_id: result.adSetId!,
        creative: JSON.stringify({ creative_id: result.creativeId }),
        status: "PAUSED",
      }, token).catch((e) => { throw explainGraphError(e); });
      result.adId = String(ad.id);
    }
    result.adsManagerUrl = adsManagerUrl(act, result.adId);
    await prisma.adCreation.update({ where: { id }, data: { status: "CREATED", step: "done", result: result as Prisma.InputJsonValue, error: null } });
    return { status: "created" };
  } catch (err) {
    const e = explainGraphError(err);
    const message = e.message.slice(0, 1000);
    const permanent = e instanceof PermanentAdError;
    if (!permanent && retry.attemptsMade + 1 < retry.maxAttempts) {
      // Keep what was created; BullMQ retries with backoff and resumes from here.
      await prisma.adCreation.update({ where: { id }, data: { status: "PROCESSING", step: "waiting to retry", result: result as Prisma.InputJsonValue, error: message } });
      throw e;
    }
    await prisma.adCreation.update({ where: { id }, data: { status: "FAILED", result: result as Prisma.InputJsonValue, error: message } });
    return { status: "failed" };
  }
}

/**
 * The creative's carousel lives in an unpublished Page post (effective_object_story_id).
 * Publish it on the Page with the Page's own token (is_published=true), then read it
 * back to confirm. Meta decides whether a post made through ad tools may be published;
 * if it refuses, nothing is published and nothing is spent, and the reason is shown.
 */
async function publishCarouselPost(
  prisma: PrismaClient, row: { socialAccountId: string; pageId: string; workspaceId: string },
  result: Result, deps: AdsDeps, userToken: string, save: (step: string) => Promise<void>,
): Promise<void> {
  if (!result.postId) {
    await save("finding the carousel post");
    for (let i = 0; i < 12 && !result.postId; i++) {
      const c = await deps.graphGet(result.creativeId!, { fields: "effective_object_story_id" }, userToken).catch((e) => { throw explainGraphError(e); });
      if (c.effective_object_story_id) result.postId = String(c.effective_object_story_id);
      else await deps.sleep(5000);
    }
    if (!result.postId) throw new GraphError("Meta hasn't made the carousel's Page post yet; will check again.", undefined, undefined, undefined, true);
    await save("carousel post ready");
  }
  const profile = await prisma.socialProfile.findFirst({ where: { socialAccountId: row.socialAccountId, providerProfileId: row.pageId } });
  const cipher = (profile?.metadata as { tokenCiphertext?: string } | null)?.tokenCiphertext;
  if (!cipher) throw new PermanentAdError("This Page's access token is missing. Reconnect the Facebook account, then try again.");
  const pageToken = decryptSecret(cipher);
  await save("publishing to the Page");
  try {
    await deps.graphPost(result.postId, { is_published: "true" }, pageToken);
  } catch (e) {
    const ge = explainGraphError(e);
    if (!(ge instanceof PermanentAdError)) throw ge;
    throw new PermanentAdError(`Meta made the carousel but refused to publish it on the Page (${ge.message.replace(/^Meta refused: /, "")}). Nothing was published and no ad was created.`);
  }
  const p = await deps.graphGet(result.postId, { fields: "is_published,permalink_url" }, pageToken).catch(() => null);
  if (p && p.is_published === false) {
    throw new PermanentAdError("Meta accepted the request but the carousel post is still unpublished. Nothing was published and no ad was created.");
  }
  if (p?.permalink_url && /^https:\/\/(www\.)?facebook\.com\//.test(p.permalink_url)) result.postUrl = p.permalink_url;
}

async function uploadImage(deps: AdsDeps, act: string, bytes: Buffer, fileName: string, token: string): Promise<string> {
  const r = await deps.graphPost(`${act}/adimages`, { bytes: bytes.toString("base64"), name: fileName.slice(0, 100) }, token).catch((e) => { throw explainGraphError(e); });
  const first = Object.values((r.images ?? {}) as Record<string, { hash?: string }>)[0];
  if (!first?.hash) throw new PermanentAdError("Meta accepted the image but returned no image hash.");
  return first.hash;
}

async function waitForVideo(deps: AdsDeps, videoId: string, token: string): Promise<void> {
  const deadline = Date.now() + VIDEO_READY_TIMEOUT_MS();
  for (;;) {
    const v = await deps.graphGet(videoId, { fields: "status" }, token).catch((e) => { throw explainGraphError(e); });
    const st = String(v.status?.video_status ?? "");
    if (st === "ready") return;
    if (st === "error") {
      throw new PermanentAdError(`Meta couldn't process a video (${v.status?.processing_phase?.error?.message ?? "processing error"}). Check that the media link is reachable by Meta, or re-upload the video.`);
    }
    if (Date.now() > deadline) throw new GraphError("Meta is still processing a video; will check again.", undefined, undefined, undefined, true);
    await deps.sleep(5000);
  }
}
