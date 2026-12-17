/**
 * Publishing-eligibility checks per connected profile.
 *
 * Every check is backed by a documented provider API call or by data the
 * provider returned to us (scopes, Page tasks). When we can't verify
 * something, the check is "unknown" — never a guessed "pass".
 */

export type CheckStatus = "pass" | "warn" | "fail" | "unknown";

export interface EligibilityCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** What the user can do about a warn/fail/unknown. */
  fix?: string;
  /** false = informational; it never changes `canPublish`. Default true. */
  blocking?: boolean;
}

export interface Eligibility {
  /** true = every blocking check passed; false = a check failed; null = couldn't confirm. */
  canPublish: boolean | null;
  checks: EligibilityCheck[];
  checkedAt: string;
}

export function summarize(checks: EligibilityCheck[], now = new Date()): Eligibility {
  const blocking = checks.filter((c) => c.blocking !== false);
  const canPublish = blocking.some((c) => c.status === "fail")
    ? false
    : blocking.some((c) => c.status === "unknown")
      ? null
      : true;
  return { canPublish, checks, checkedAt: now.toISOString() };
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Graph error codes meaning "the token is no longer valid". */
const isTokenError = (e: unknown) => (e as { code?: number })?.code === 190;
const isPermissionError = (e: unknown) => [10, 200, 3].includes((e as { code?: number })?.code ?? -1);

const REFRESH = "Use Refresh permissions on this account and approve every requested permission.";
const RECONNECT = "Reconnect the account (Refresh permissions) so adstools gets a new token.";

/* ------------------------------- Meta helpers ------------------------------- */

export interface MetaScopeView {
  /** Granted scopes from debug_token (live) or the stored snapshot. */
  granted: string[];
  /** granular_scopes from debug_token; empty when unavailable. */
  granular: { scope: string; targetIds: string[] | null }[];
  /** Whether `granted` came from a live debug_token call. */
  live: boolean;
}

function scopeCheck(id: string, label: string, required: string[], targetId: string, scopes: MetaScopeView): EligibilityCheck {
  const missing = required.filter((s) => !scopes.granted.includes(s));
  if (missing.length) {
    return { id, label, status: "fail", detail: `Missing permission${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`, fix: REFRESH };
  }
  // granular_scopes lists the specific Pages / IG accounts a scope was granted for.
  const notForThis = required.filter((s) => {
    const g = scopes.granular.find((x) => x.scope === s);
    return g?.targetIds?.length ? !g.targetIds.includes(targetId) : false;
  });
  if (notForThis.length) {
    return {
      id, label, status: "fail",
      detail: `${notForThis.join(", ")} ${notForThis.length > 1 ? "were" : "was"} granted for other accounts, not this one.`,
      fix: "Use Refresh permissions and, in Facebook's dialog, select this Page / Instagram account.",
    };
  }
  return {
    id, label, status: scopes.live ? "pass" : "warn",
    detail: scopes.live ? `Granted: ${required.join(", ")}.` : `Granted at last connection (not re-checked live): ${required.join(", ")}.`,
    fix: scopes.live ? undefined : "Add the Meta app ID and secret in Admin → Integrations so permissions can be checked live.",
  };
}

function pageTaskCheck(pageTasks: string[] | null, pageName: string): EligibilityCheck {
  if (pageTasks === null) {
    return { id: "page_task", label: "Page role allows posting", status: "unknown", detail: "No Page task snapshot stored for this profile.", fix: "Use Refresh permissions to record your Page tasks." };
  }
  if (pageTasks.includes("CREATE_CONTENT")) {
    return { id: "page_task", label: "Page role allows posting", status: "pass", detail: `Your tasks on ${pageName}: ${pageTasks.join(", ")}.` };
  }
  return {
    id: "page_task", label: "Page role allows posting", status: "fail",
    detail: `Your tasks on ${pageName} (${pageTasks.join(", ") || "none"}) don't include CREATE_CONTENT.`,
    fix: "Ask a Page admin to give you a role with content creation (Facebook access with 'Content' or full control), then Refresh permissions.",
  };
}

/* -------------------------------- Instagram -------------------------------- */

export interface InstagramEligibilityDeps {
  getPageInstagramAccount(pageId: string, pageToken: string): Promise<{ id: string; username: string | null } | null>;
  getPublishingLimit(igUserId: string, token: string): Promise<{ quotaUsage: number; config?: Record<string, unknown> }>;
}

export const INSTAGRAM_PUBLISH_SCOPES = ["instagram_basic", "instagram_content_publish", "pages_read_engagement", "pages_show_list"];

/**
 * Can this Instagram professional account publish through adstools?
 * Checks: Page still linked to this account (which also proves it's a
 * professional account), permissions incl. per-account targets, Page task,
 * and the live content_publishing_limit endpoint (quota + API access).
 */
export async function instagramEligibility(
  input: {
    igUserId: string;
    igName: string;
    pageId: string | null;
    pageToken: string | null;
    pageTasks: string[] | null;
    accountActive: boolean;
    scopes: MetaScopeView;
  },
  deps: InstagramEligibilityDeps,
): Promise<Eligibility> {
  const checks: EligibilityCheck[] = [];

  if (!input.accountActive) {
    checks.push({ id: "connection", label: "Connection", status: "fail", detail: "This account is disconnected or its access expired.", fix: RECONNECT });
    return summarize(checks);
  }
  if (!input.pageId || !input.pageToken) {
    checks.push({ id: "linked_page", label: "Linked Facebook Page", status: "fail", detail: "No Facebook Page or Page token is stored for this Instagram account.", fix: RECONNECT });
    return summarize(checks);
  }

  // 1–2. Linked Page + professional account, live.
  try {
    const linked = await deps.getPageInstagramAccount(input.pageId, input.pageToken);
    if (!linked) {
      checks.push({
        id: "linked_page", label: "Linked Facebook Page", status: "fail",
        detail: "The Facebook Page no longer has an Instagram professional account linked.",
        fix: "In Meta Business Suite (or the Page's settings → Linked accounts) link the Instagram account to the Page, then Refresh permissions.",
      });
      checks.push({ id: "professional_account", label: "Professional account (Business or Creator)", status: "unknown", detail: "Can't be confirmed while the account isn't linked to the Page." });
    } else if (linked.id !== input.igUserId) {
      checks.push({
        id: "linked_page", label: "Linked Facebook Page", status: "fail",
        detail: `The Page is now linked to a different Instagram account${linked.username ? ` (@${linked.username})` : ""}.`,
        fix: "Relink the original account to the Page, or Refresh permissions to connect the newly linked account.",
      });
      checks.push({ id: "professional_account", label: "Professional account (Business or Creator)", status: "unknown", detail: "This account is no longer the one linked to the Page." });
    } else {
      checks.push({ id: "linked_page", label: "Linked Facebook Page", status: "pass", detail: `Linked to Facebook Page ${input.pageId}.` });
      checks.push({
        id: "professional_account", label: "Professional account (Business or Creator)", status: "pass",
        detail: "Meta reports it as the Page's linked Instagram professional account (personal accounts can't be linked this way).",
      });
    }
  } catch (e) {
    checks.push({
      id: "linked_page", label: "Linked Facebook Page", status: isTokenError(e) ? "fail" : "unknown",
      detail: `Couldn't read the Page: ${errMsg(e)}`, fix: isTokenError(e) ? RECONNECT : undefined,
    });
  }

  // 3. Permissions (incl. which accounts they were granted for).
  checks.push(scopeCheck("permissions", "Instagram publishing permissions", INSTAGRAM_PUBLISH_SCOPES, input.igUserId, input.scopes));

  // 4. Page task.
  checks.push(pageTaskCheck(input.pageTasks, `Page ${input.pageId}`));

  // 5. Publishing API + daily quota, live.
  try {
    const lim = await deps.getPublishingLimit(input.igUserId, input.pageToken);
    const total = Number((lim.config as { quota_total?: number } | undefined)?.quota_total ?? NaN);
    const hours = Math.round(Number((lim.config as { quota_duration?: number } | undefined)?.quota_duration ?? 86400) / 3600);
    if (Number.isFinite(total) && lim.quotaUsage >= total) {
      checks.push({
        id: "publishing_quota", label: "Publishing API and daily limit", status: "fail",
        detail: `Daily publishing limit reached: ${lim.quotaUsage} of ${total} posts in the last ${hours} h.`,
        fix: "Wait until older posts fall outside the window; scheduled posts will be retried later.",
      });
    } else if (Number.isFinite(total) && lim.quotaUsage >= total * 0.8) {
      checks.push({ id: "publishing_quota", label: "Publishing API and daily limit", status: "warn", detail: `Close to the limit: ${lim.quotaUsage} of ${total} posts in the last ${hours} h.` });
    } else {
      checks.push({
        id: "publishing_quota", label: "Publishing API and daily limit", status: "pass",
        detail: Number.isFinite(total)
          ? `Publishing API answered: ${lim.quotaUsage} of ${total} posts used in the last ${hours} h.`
          : `Publishing API answered: ${lim.quotaUsage} posts in the last 24 h.`,
      });
    }
  } catch (e) {
    checks.push({
      id: "publishing_quota", label: "Publishing API and daily limit",
      status: isTokenError(e) || isPermissionError(e) ? "fail" : "unknown",
      detail: `Meta refused the publishing-limit check: ${errMsg(e)}`,
      fix: isTokenError(e)
        ? RECONNECT
        : isPermissionError(e)
          ? `${REFRESH} If your access to the Page comes through Business Manager, Meta also requires ads_read (or ads_management) — an admin can enable it in Admin → Integrations → Meta scopes.`
          : "Try again later.",
    });
  }

  return summarize(checks);
}

/* ------------------------------- Facebook Page ------------------------------ */

export const FACEBOOK_PUBLISH_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts"];

export async function facebookPageEligibility(
  input: { pageId: string; pageName: string; pageToken: string | null; pageTasks: string[] | null; accountActive: boolean; scopes: MetaScopeView },
  deps: { getPage(pageId: string, token: string): Promise<unknown> },
): Promise<Eligibility> {
  const checks: EligibilityCheck[] = [];
  if (!input.accountActive) {
    checks.push({ id: "connection", label: "Connection", status: "fail", detail: "This account is disconnected or its access expired.", fix: RECONNECT });
    return summarize(checks);
  }
  if (!input.pageToken) {
    checks.push({ id: "page_token", label: "Page access", status: "fail", detail: "No Page token is stored for this Page.", fix: RECONNECT });
    return summarize(checks);
  }
  try {
    await deps.getPage(input.pageId, input.pageToken);
    checks.push({ id: "page_token", label: "Page access", status: "pass", detail: "Meta accepted the stored Page token." });
  } catch (e) {
    checks.push({ id: "page_token", label: "Page access", status: isTokenError(e) ? "fail" : "unknown", detail: `Meta rejected the Page token: ${errMsg(e)}`, fix: RECONNECT });
  }
  checks.push(scopeCheck("permissions", "Page publishing permissions", FACEBOOK_PUBLISH_SCOPES, input.pageId, input.scopes));
  checks.push(pageTaskCheck(input.pageTasks, input.pageName));
  return summarize(checks);
}

/* --------------------------------- YouTube --------------------------------- */

export interface YouTubeEligibilityDeps {
  /** Mint an access token from the stored refresh token; `scope` = scopes Google says are granted. */
  refresh(): Promise<{ accessToken: string; scope?: string }>;
  getChannelStatus(accessToken: string, channelId: string): Promise<{
    id: string; title: string; privacyStatus: string | null; isLinked: boolean | null; longUploadsStatus: string | null; madeForKids: boolean | null;
  } | null>;
  getVideoStatuses(accessToken: string, ids: string[]): Promise<Map<string, { privacyStatus: string | null; uploadStatus: string | null; failureReason: string | null; rejectionReason: string | null }>>;
}

const YT_UPLOAD_SCOPE = "https://www.googleapis.com/auth/youtube.upload";

/**
 * Can this YouTube channel receive uploads from adstools? Live checks: token
 * refresh (and the granted scopes Google returns with it), channel status
 * (channels.list part=status), and — if adstools uploaded before — the actual
 * privacy of the latest upload vs what was requested (videos.list part=status).
 */
export async function youtubeEligibility(
  input: {
    channelId: string;
    accountActive: boolean;
    hasRefreshToken: boolean;
    lastUpload: { videoId: string; requestedPrivacy: string } | null;
  },
  deps: YouTubeEligibilityDeps,
): Promise<Eligibility> {
  const checks: EligibilityCheck[] = [];
  if (!input.accountActive || !input.hasRefreshToken) {
    checks.push({ id: "connection", label: "Connection", status: "fail", detail: input.accountActive ? "No refresh token is stored, so adstools can't get access later." : "This account is disconnected.", fix: RECONNECT });
    return summarize(checks);
  }

  let token: { accessToken: string; scope?: string };
  try {
    token = await deps.refresh();
    checks.push({ id: "connection", label: "Google access", status: "pass", detail: "Google issued a fresh access token." });
  } catch (e) {
    const revoked = /invalid_grant/i.test(errMsg(e)) || (e as { reason?: string })?.reason === "invalid_grant";
    checks.push({
      id: "connection", label: "Google access", status: revoked ? "fail" : "unknown",
      detail: revoked ? "Google says access was revoked or expired (invalid_grant)." : `Couldn't refresh access: ${errMsg(e)}`,
      fix: revoked ? RECONNECT : "Try again later.",
    });
    return summarize(checks);
  }

  const granted = token.scope ? token.scope.split(/\s+/) : null;
  checks.push(
    granted === null
      ? { id: "upload_permission", label: "Upload permission", status: "unknown", detail: "Google didn't return the granted scopes." }
      : granted.includes(YT_UPLOAD_SCOPE)
        ? { id: "upload_permission", label: "Upload permission", status: "pass", detail: "youtube.upload is granted." }
        : { id: "upload_permission", label: "Upload permission", status: "fail", detail: "youtube.upload isn't granted, so videos can't be uploaded.", fix: REFRESH },
  );

  let accessToken = token.accessToken;
  try {
    const ch = await deps.getChannelStatus(accessToken, input.channelId);
    if (!ch) {
      checks.push({ id: "channel", label: "Channel access", status: "fail", detail: "This Google account no longer manages the connected channel.", fix: "Sign in with the account that owns the channel (Refresh permissions)." });
    } else {
      checks.push(
        ch.isLinked === false
          ? { id: "channel", label: "Channel access", status: "fail", detail: `${ch.title} isn't linked to a YouTube channel identity.`, fix: "Finish setting up the channel on youtube.com, then Refresh permissions." }
          : { id: "channel", label: "Channel access", status: "pass", detail: `Uploading to ${ch.title}.` },
      );
      checks.push(
        ch.privacyStatus === "private"
          ? { id: "channel_privacy", label: "Channel visibility", status: "warn", detail: "The channel is private, so its videos aren't visible to the public.", blocking: false }
          : { id: "channel_privacy", label: "Channel visibility", status: "pass", detail: `Channel is ${ch.privacyStatus ?? "visible"}.`, blocking: false },
      );
      const lu = ch.longUploadsStatus;
      checks.push(
        lu === "allowed"
          ? { id: "long_uploads", label: "Videos longer than 15 minutes", status: "pass", detail: "Allowed.", blocking: false }
          : lu === "eligible"
            ? { id: "long_uploads", label: "Videos longer than 15 minutes", status: "warn", detail: "Not yet — the channel can unlock them after the owner verifies the account.", fix: "Verify the account at youtube.com/verify.", blocking: false }
            : lu === "disallowed"
              ? { id: "long_uploads", label: "Videos longer than 15 minutes", status: "warn", detail: "Not allowed for this channel; uploads over 15 minutes will fail.", blocking: false }
              : { id: "long_uploads", label: "Videos longer than 15 minutes", status: "unknown", detail: "YouTube didn't report this for the request.", blocking: false },
      );
      if (ch.madeForKids) {
        checks.push({ id: "made_for_kids", label: "Made for kids", status: "warn", detail: "The channel is set as made for kids; YouTube limits features such as comments on its videos.", blocking: false });
      }
    }
  } catch (e) {
    checks.push({ id: "channel", label: "Channel access", status: "unknown", detail: `Couldn't read the channel: ${errMsg(e)}` });
  }

  // Publishing status of the last adstools upload: requested vs actual privacy.
  if (!input.lastUpload) {
    checks.push({
      id: "upload_visibility", label: "Visibility of uploads", status: "unknown", blocking: false,
      detail: "No upload from adstools yet. After the first upload, this compares the visibility you chose with what YouTube applied.",
    });
  } else {
    try {
      const st = (await deps.getVideoStatuses(accessToken, [input.lastUpload.videoId])).get(input.lastUpload.videoId);
      if (!st) {
        checks.push({ id: "upload_visibility", label: "Visibility of uploads", status: "unknown", blocking: false, detail: "The last uploaded video wasn't found (it may have been deleted)." });
      } else if (st.uploadStatus === "rejected" || st.uploadStatus === "failed") {
        checks.push({ id: "upload_visibility", label: "Visibility of uploads", status: "warn", blocking: false, detail: `YouTube ${st.uploadStatus} the last upload (${st.rejectionReason ?? st.failureReason ?? "no reason given"}).` });
      } else if (input.lastUpload.requestedPrivacy !== "private" && st.privacyStatus === "private") {
        checks.push({
          id: "upload_visibility", label: "Visibility of uploads", status: "warn", blocking: false,
          detail: `The last upload was requested as ${input.lastUpload.requestedPrivacy} but YouTube reports it as private.`,
          fix: "Google documents that uploads from an API project that hasn't passed the YouTube API compliance audit can be locked to private, and some creator account settings also default uploads to private. Check YouTube Studio; to lift an API lock, the app owner submits the YouTube API Services audit form.",
        });
      } else {
        checks.push({ id: "upload_visibility", label: "Visibility of uploads", status: "pass", blocking: false, detail: `The last upload is ${st.privacyStatus}, as requested.` });
      }
    } catch (e) {
      checks.push({ id: "upload_visibility", label: "Visibility of uploads", status: "unknown", blocking: false, detail: `Couldn't read the last upload: ${errMsg(e)}` });
    }
  }
  return summarize(checks);
}

/* --------------------------------- TikTok --------------------------------- */

export interface TikTokEligibilityDeps {
  /** Mint an access token from the stored refresh token; `scope` = TikTok's granted scopes (comma-separated). */
  refresh(): Promise<{ accessToken: string; scope?: string }>;
  queryCreatorPostingInfo(accessToken: string): Promise<{
    username: string | null; nickname: string | null; privacyLevelOptions: string[];
    commentDisabled: boolean | null; duetDisabled: boolean | null; stitchDisabled: boolean | null; maxVideoPostDurationSec: number | null;
  }>;
}

const TIKTOK_REQUIRED = ["user.info.basic", "video.publish"];
const AUDIT_FIX = "The app owner completes TikTok's Content Posting API audit, then sets TIKTOK_APP_AUDITED=yes in Admin → Integrations.";

/**
 * Can this TikTok account receive posts from adstools? Live checks: token
 * refresh + granted scopes, and creator_info (posting restrictions, privacy
 * options, max duration). Whether the app passed TikTok's audit can't be read
 * from any API, so it comes from the operator setting `appAudited`, combined
 * with the account's live privacy and the last recorded TikTok rejection.
 * adstools never works around the unaudited-app restrictions.
 */
export async function tiktokEligibility(
  input: { accountActive: boolean; hasRefreshToken: boolean; appAudited: boolean; lastUnauditedRejection: boolean },
  deps: TikTokEligibilityDeps,
): Promise<Eligibility> {
  const checks: EligibilityCheck[] = [];
  if (!input.accountActive || !input.hasRefreshToken) {
    checks.push({ id: "connection", label: "Connection", status: "fail", detail: input.accountActive ? "No refresh token is stored, so adstools can't get access later." : "This account is disconnected.", fix: RECONNECT });
    return summarize(checks);
  }

  let token: { accessToken: string; scope?: string };
  try {
    token = await deps.refresh();
    checks.push({ id: "connection", label: "TikTok access", status: "pass", detail: "TikTok issued a fresh access token." });
  } catch (e) {
    const code = (e as { code?: string })?.code;
    const revoked = code === "invalid_grant" || /invalid_grant|refresh_token/i.test(errMsg(e));
    checks.push({
      id: "connection", label: "TikTok access", status: revoked ? "fail" : "unknown",
      detail: revoked ? "TikTok says the refresh token is expired or revoked." : `Couldn't refresh access: ${errMsg(e)}`,
      fix: revoked ? RECONNECT : "Try again later.",
    });
    return summarize(checks);
  }

  const granted = token.scope ? token.scope.split(/[,\s]+/).filter(Boolean) : null;
  if (granted === null) {
    checks.push({ id: "permissions", label: "Permissions", status: "unknown", detail: "TikTok didn't return the granted scopes." });
  } else {
    const missing = TIKTOK_REQUIRED.filter((s) => !granted.includes(s));
    checks.push(missing.length
      ? { id: "permissions", label: "Permissions", status: "fail", detail: `Not granted: ${missing.join(", ")}.`, fix: REFRESH }
      : { id: "permissions", label: "Permissions", status: "pass", detail: `Granted: ${granted.join(", ")}.` });
  }

  let info: Awaited<ReturnType<TikTokEligibilityDeps["queryCreatorPostingInfo"]>> | null = null;
  try {
    info = await deps.queryCreatorPostingInfo(token.accessToken);
    checks.push({ id: "creator", label: "Posting status", status: "pass", detail: `TikTok allows ${info.nickname ?? info.username ?? "this creator"} to post right now.` });
  } catch (e) {
    const code = (e as { code?: string })?.code ?? "";
    const known: Record<string, EligibilityCheck> = {
      spam_risk_user_banned_from_posting: { id: "creator", label: "Posting status", status: "fail", detail: "TikTok has banned this account from making new posts.", fix: "Resolve it with TikTok in the TikTok app; adstools can't change this." },
      spam_risk_too_many_posts: { id: "creator", label: "Posting status", status: "warn", detail: "This account reached TikTok's daily posting limit for API posts.", fix: "Wait until tomorrow; scheduled posts will be retried." },
      reached_active_user_cap: { id: "creator", label: "Posting status", status: "warn", detail: "The app reached TikTok's daily limit of active posting users.", fix: input.appAudited ? "Try again tomorrow." : `Try again tomorrow. Unaudited apps are limited to 5 posting users per 24 hours. ${AUDIT_FIX}` },
      scope_not_authorized: { id: "creator", label: "Posting status", status: "fail", detail: "The token doesn't include video.publish.", fix: REFRESH },
      access_token_invalid: { id: "creator", label: "Posting status", status: "fail", detail: "TikTok rejected the access token.", fix: RECONNECT },
    };
    checks.push(known[code] ?? { id: "creator", label: "Posting status", status: "unknown", detail: `Couldn't read posting status: ${errMsg(e)}`, fix: "Try again later." });
  }

  if (info) {
    const opts = info.privacyLevelOptions;
    const isPrivate = opts.includes("FOLLOWER_OF_CREATOR") ? true : opts.includes("PUBLIC_TO_EVERYONE") ? false : null;
    checks.push({
      id: "privacy_options", label: "Privacy options", status: "pass", blocking: false,
      detail: `${isPrivate === true ? "Private account" : isPrivate === false ? "Public account" : "Account"}; TikTok offers: ${opts.join(", ") || "none"}. adstools posts as Only me (SELF_ONLY).`,
    });
    if (input.appAudited) {
      checks.push({
        id: "app_audit", label: "App review", status: input.lastUnauditedRejection ? "warn" : "pass",
        detail: input.lastUnauditedRejection
          ? "Marked as audited, but TikTok's last response for this account said the app is unaudited."
          : "The operator marked this app as approved in TikTok's audit.",
        fix: input.lastUnauditedRejection ? "Confirm the audit status in the TikTok developer portal and correct TIKTOK_APP_AUDITED." : undefined,
      });
    } else if (isPrivate === false) {
      checks.push({
        id: "app_audit", label: "App review", status: "fail",
        detail: "This app hasn't passed TikTok's audit, and TikTok blocks unaudited apps from posting to public accounts (unaudited_client_can_only_post_to_private_accounts).",
        fix: `Set the TikTok account to private, or: ${AUDIT_FIX}`,
      });
    } else if (isPrivate === null && input.lastUnauditedRejection) {
      checks.push({
        id: "app_audit", label: "App review", status: "fail",
        detail: "TikTok rejected the last post because this app is unaudited and the account wasn't private.",
        fix: `Set the TikTok account to private, or: ${AUDIT_FIX}`,
      });
    } else {
      checks.push({
        id: "app_audit", label: "App review", status: "warn", blocking: false,
        detail: "Unaudited app: posts stay private (SELF_ONLY), the account must stay private, and at most 5 users can post per 24 hours.",
        fix: AUDIT_FIX,
      });
    }
    if (info.maxVideoPostDurationSec != null) {
      checks.push({ id: "max_duration", label: "Longest video", status: "pass", blocking: false, detail: `TikTok accepts videos up to ${info.maxVideoPostDurationSec} seconds from this account.` });
    }
    const off = [info.commentDisabled && "comments", info.duetDisabled && "Duet", info.stitchDisabled && "Stitch"].filter(Boolean);
    if (off.length) {
      checks.push({ id: "interactions", label: "Interactions", status: "warn", blocking: false, detail: `Turned off in this account's settings: ${off.join(", ")}.` });
    }
  }
  return summarize(checks);
}
