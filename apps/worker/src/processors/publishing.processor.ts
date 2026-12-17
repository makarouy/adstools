import type { Prisma, PrismaClient } from "@socialflow/database";
import { decryptSecret, encryptSecret, facebook, instagram, youtube, tiktok, providerSchedulesNatively, successTargetStatus } from "@socialflow/shared";
import { s3PublicUrl } from "../media-url";
import { setting } from "../settings";

/** Result of a publish attempt. `recovered` means Meta confirmed the post via
 * container reconciliation but the real media id is unknown; `providerPostId`
 * is then null and the container id is preserved separately. */
type PublishOutcome = {
  providerPostId: string | null;
  permalink?: string;
  recovered?: boolean;
  containerId?: string;
  /** TikTok's public video id (for analytics), when returned. */
  postId?: string;
  /** Real publication time reported by the provider, when known. */
  publishedAt?: Date;
  /** Facebook video id of a native video/reel upload. */
  videoId?: string;
};

/** Build a recovered outcome: confirmed published, real media id unknown. */
function recovered(containerId: string): PublishOutcome {
  return { providerPostId: null, recovered: true, containerId };
}

/** Park a job for manual reconciliation without re-publishing. */
async function markNeedsReconciliation(
  prisma: PrismaClient,
  jobId: string,
  targetId: string,
  postId: string,
  containerId: string | null,
  message: string,
): Promise<{ status: "needs_reconciliation" }> {
  await prisma.publishJob.update({
    where: { id: jobId },
    data: {
      status: "NEEDS_RECONCILIATION",
      phase: "ambiguous",
      providerContainerId: containerId,
      lastError: message,
    },
  });
  await prisma.postTarget.update({ where: { id: targetId }, data: { status: "PROCESSING" } });
  await recomputePostStatus(prisma, postId);
  return { status: "needs_reconciliation" };
}

/**
 * Processes one publish job: loads the target, decrypts the Page token, calls
 * the provider, and records the outcome. Designed to be idempotent — if a job
 * already succeeded, it is a no-op, so BullMQ retries never double-post.
 */
export async function processPublishJob(
  prisma: PrismaClient,
  publishJobId: string,
): Promise<{ status: "succeeded" | "recovered" | "skipped" | "failed" | "needs_reconciliation"; error?: string }> {
  const job = await prisma.publishJob.findUnique({
    where: { id: publishJobId },
    include: {
      result: true,
      postTarget: {
        include: {
          post: { include: { media: { include: { mediaAsset: true }, orderBy: { position: "asc" } } } },
          socialProfile: { include: { socialAccount: true } },
        },
      },
    },
  });

  if (!job) return { status: "skipped" };
  if (job.status === "SUCCEEDED" || job.result) return { status: "skipped" };

  const target = job.postTarget;
  const profile = target.socialProfile;
  const account = profile.socialAccount;

  const options = (target.providerOptions ?? {}) as {
    kind?: facebook.PublishKind;
    carouselMode?: "media" | "link" | null;
    title?: string | null;
    youtubePrivacy?: "public" | "unlisted" | "private" | null;
    link?: string | null;
    cta?: facebook.CtaType | null;
    cards?: facebook.CarouselCard[] | null;
    firstComment?: string | null;
    scheduledAt?: number | null;
  };

  await prisma.publishJob.update({
    where: { id: job.id },
    data: { status: "PROCESSING", attempts: { increment: 1 } },
  });

  try {
    if (
      account.provider !== "FACEBOOK" && account.provider !== "INSTAGRAM" &&
      account.provider !== "YOUTUBE" && account.provider !== "TIKTOK"
    ) {
      throw new Error(`Provider ${account.provider} is not supported yet`);
    }
    // Facebook/Instagram publish with the Page token stored in the profile
    // metadata. YouTube/TikTok use the account's OAuth tokens (own branches).
    const meta = (profile.metadata ?? {}) as { tokenCiphertext?: string };
    const pageToken =
      account.provider === "YOUTUBE" || account.provider === "TIKTOK"
        ? "" // not used for YouTube/TikTok
        : (() => {
            if (!meta.tokenCiphertext) throw new Error("Missing access token; reconnect the account");
            return decryptSecret(meta.tokenCiphertext);
          })();
    // Ordered media with type, for providers that need per-item handling.
    const mediaItems = target.post.media
      .filter((m) => m.mediaAsset.objectKey)
      .map((m) => ({
        url: s3PublicUrl(m.mediaAsset.objectKey as string),
        type: (m.mediaAsset.mimeType.startsWith("image/") ? "image" : "video") as "image" | "video",
      }));
    const mediaUrls = mediaItems.map((m) => m.url);

    // Native scheduling exists only on Facebook (scheduled_publish_time); every
    // other provider is scheduled by delaying the job, so when it runs it
    // publishes immediately and must be marked PUBLISHED, not SCHEDULED.
    const nativeScheduled = providerSchedulesNatively(account.provider) && !!options.scheduledAt;

    let out: PublishOutcome | undefined;

    if (account.provider === "INSTAGRAM") {
      // Instagram has no native scheduling: the delayed job publishes now.
      const igInput = {
        kind: (options.kind as instagram.IgKind) ?? "photos",
        igUserId: profile.providerProfileId,
        pageToken,
        caption: target.post.caption ?? undefined,
        items: mediaItems,
      };

      let containerId = job.providerContainerId ?? null;
      // Did a previous attempt already SEND media_publish to Meta? If so, the
      // publish may have landed even though we never saw the response. We must
      // reconcile — never re-send — because Instagram does not de-duplicate.
      const publishMayHaveStarted = job.phase === "publish_started" || job.phase === "ambiguous";

      if (containerId && publishMayHaveStarted) {
        // CRASH RECOVERY after a publish request was already in flight.
        const st = await instagram.getContainerStatus(containerId, pageToken).catch(() => "UNKNOWN");
        if (st === "PUBLISHED") {
          // Meta confirms it published. Record a recovered state WITHOUT
          // publishing again. We do not have the real media id here, so we keep
          // the container id separately and never fake a media id.
          out = recovered(containerId);
        } else {
          // FINISHED / IN_PROGRESS / UNKNOWN / ERROR: we cannot prove the earlier
          // publish did NOT reach Meta. Re-publishing could double-post, so we
          // stop and leave it for reconciliation. A container still reporting
          // FINISHED is NOT treated as "safe to publish again".
          return await markNeedsReconciliation(
            prisma,
            job.id,
            target.id,
            target.postId,
            containerId,
            `Publish already attempted (phase=${job.phase}); container status ${st}. Left for reconciliation to avoid a duplicate post.`,
          );
        }
      } else if (containerId) {
        // A container was built but publishing had NOT started yet. Safe to use
        // it if still valid; rebuild if it expired/errored.
        const st = await instagram.getContainerStatus(containerId, pageToken).catch(() => "UNKNOWN");
        if (st === "PUBLISHED") out = recovered(containerId);
        else if (st !== "FINISHED") containerId = null;
      }

      if (!out) {
        instagram.assertInstagramPublishable(igInput.kind, igInput.items); // strict pre-flight
        if (!containerId) {
          await prisma.publishJob.update({ where: { id: job.id }, data: { phase: "container_building", providerContainerId: null } });
          containerId = await instagram.buildInstagramContainer(igInput);
          await prisma.publishJob.update({ where: { id: job.id }, data: { phase: "container_ready", providerContainerId: containerId } });
        }
        // Persist publish_started BEFORE sending, so a crash here is recoverable.
        await prisma.publishJob.update({ where: { id: job.id }, data: { phase: "publish_started" } });
        try {
          out = await instagram.publishInstagramContainer(igInput.igUserId, pageToken, containerId);
        } catch (err) {
          if (err instanceof instagram.AmbiguousPublishError) {
            // The publish MAY have succeeded (network failure or HTTP 5xx after
            // the request). Reconcile once; never blindly retry.
            const st = await instagram.getContainerStatus(containerId, pageToken).catch(() => "UNKNOWN");
            if (st === "PUBLISHED") {
              out = recovered(containerId);
            } else {
              return await markNeedsReconciliation(
                prisma,
                job.id,
                target.id,
                target.postId,
                containerId,
                err.message,
              );
            }
          } else {
            // Definitive provider rejection at media_publish (4xx incl. 429):
            // Meta did NOT accept the request. Roll the phase back to
            // container_ready (keeping the container id) so a BullMQ retry
            // re-publishes the SAME container instead of entering reconciliation
            // and parking the job. Duplicate protection is preserved because we
            // only reach here when the publish was definitely not committed;
            // ambiguous/5xx results take the branch above.
            await prisma.publishJob.update({
              where: { id: job.id },
              data: { phase: "container_ready", providerContainerId: containerId },
            });
            throw err; // outer catch logs the attempt + classifies retry vs permanent
          }
        }
      }
    } else if (account.provider === "YOUTUBE") {
      // YouTube uses the account's OAuth refresh token to mint a fresh access
      // token, then uploads the single video via the resumable protocol.
      // Scheduling is native (status.publishAt), like Facebook.
      const acct = account as { id: string; refreshCiphertext?: string | null };
      if (!acct.refreshCiphertext) throw new Error("Reconnect YouTube: no refresh token stored");
      const clientId = await setting(prisma, "GOOGLE_CLIENT_ID");
      const clientSecret = await setting(prisma, "GOOGLE_CLIENT_SECRET");
      if (!clientId || !clientSecret) throw new Error("YouTube integration is not configured");

      const refreshToken = decryptSecret(acct.refreshCiphertext);
      const tokens = await youtube.refreshAccessToken({ clientId, clientSecret, refreshToken });

      // Persist the fresh access token + expiry (encrypted) for observability.
      await prisma.socialAccount.update({
        where: { id: acct.id },
        data: {
          tokenCiphertext: encryptSecret(tokens.accessToken),
          tokenExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
        },
      });

      const first = target.post.media.find((m) => m.mediaAsset.objectKey);
      if (!first) throw new Error("YouTube post has no uploadable video");
      const mediaUrl = s3PublicUrl(first.mediaAsset.objectKey as string);
      const mediaRes = await fetch(mediaUrl, { signal: AbortSignal.timeout(120_000) });
      if (!mediaRes.ok || !mediaRes.body) {
        throw new Error(`Could not fetch the video from storage (HTTP ${mediaRes.status})`);
      }
      const contentLength = Number(mediaRes.headers.get("content-length")) || undefined;

      const caption = target.post.caption ?? "";
      const title = (options.title ?? caption.split("\n")[0] ?? "").trim() || "Untitled video";
      const publishAt = options.scheduledAt ? new Date(options.scheduledAt * 1000).toISOString() : undefined;

      out = await youtube.publishVideo({
        accessToken: tokens.accessToken,
        title: title.slice(0, 100), // YouTube title limit
        description: caption || undefined,
        privacy: options.youtubePrivacy ?? "public",
        publishAt,
        media: {
          body: mediaRes.body as unknown as BodyInit,
          contentType: first.mediaAsset.mimeType || "video/*",
          contentLength,
        },
      });
    } else if (account.provider === "TIKTOK") {
      // TikTok: refresh the access token, then upload the single video via the
      // Content Posting API (init → upload → poll). No native scheduling — a
      // scheduled job was worker-delayed, so it publishes now.
      const acct = account as { id: string; refreshCiphertext?: string | null };
      if (!acct.refreshCiphertext) throw new Error("Reconnect TikTok: no refresh token stored");
      const clientKey = await setting(prisma, "TIKTOK_CLIENT_KEY");
      const clientSecret = await setting(prisma, "TIKTOK_CLIENT_SECRET");
      if (!clientKey || !clientSecret) throw new Error("TikTok integration is not configured");

      const refreshToken = decryptSecret(acct.refreshCiphertext);
      const tokens = await tiktok.refreshAccessToken({ clientKey, clientSecret, refreshToken });
      await prisma.socialAccount.update({
        where: { id: acct.id },
        data: {
          tokenCiphertext: encryptSecret(tokens.accessToken),
          refreshCiphertext: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : undefined,
          tokenExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
        },
      });

      const first = target.post.media.find((m) => m.mediaAsset.objectKey);
      if (!first) throw new Error("TikTok post has no uploadable video");
      const mediaUrl = s3PublicUrl(first.mediaAsset.objectKey as string);
      const mediaRes = await fetch(mediaUrl, { signal: AbortSignal.timeout(120_000) });
      if (!mediaRes.ok || !mediaRes.body) throw new Error(`Could not fetch the video from storage (HTTP ${mediaRes.status})`);
      const contentLength = Number(mediaRes.headers.get("content-length")) || 0;
      if (!contentLength) throw new Error("TikTok upload needs a known video size; storage did not report one");

      const caption = target.post.caption ?? "";
      out = await tiktok.publishVideo({
        accessToken: tokens.accessToken,
        title: (options.title ?? caption.split("\n")[0] ?? "").slice(0, 150),
        privacy: "SELF_ONLY", // unaudited apps can only post privately
        media: { body: mediaRes.body as unknown as BodyInit, contentType: first.mediaAsset.mimeType || "video/mp4", contentLength },
      });
    } else {
      // A media carousel (ordered images) publishes to a Facebook Page as a
      // multi-photo post; the link-card carousel keeps the child_attachments path.
      const fbKind =
        options.kind === "carousel" && options.carouselMode === "media"
          ? "photos"
          : options.kind ?? "text";
      const fbInput: facebook.PublishInput = {
        kind: fbKind,
        pageId: profile.providerProfileId,
        pageToken,
        caption: target.post.caption ?? undefined,
        title: options.title ?? undefined,
        link: options.link ?? undefined,
        cta: options.cta ?? undefined,
        cards: options.cards ?? undefined,
        mediaUrls,
        scheduledAt: options.scheduledAt ?? undefined,
      };
      if (fbKind === "video" || fbKind === "reel") {
        // Native video: never re-upload after an unclear result, and only
        // report success once Facebook confirms the video was processed.
        const r = await publishFacebookNativeVideo(prisma, { ...job, status: job.status }, fbInput, target.post.createdAt);
        if (r.kind === "reconcile") {
          return await markNeedsReconciliation(prisma, job.id, target.id, target.postId, r.videoId ?? null, r.message);
        }
        out = r.out;
      } else {
        out = await facebook.publish(fbInput);
      }

      // First comment (immediate posts only). Non-fatal.
      if (out.providerPostId && options.firstComment && !options.scheduledAt) {
        try {
          await facebook.comment(out.providerPostId, options.firstComment, pageToken);
        } catch {
          /* the post itself succeeded */
        }
      }
    }

    if (!out) return { status: "skipped" }; // defensive: no path leaves out unset

    // A recovered publish is confirmed-published but we do not have the real
    // provider media id (only the container id). Store providerPostId = null and
    // keep the container id in metadata — never a fabricated `ig_container:` id.
    const metadata: Record<string, unknown> = {};
    if (out.permalink) metadata.permalink = out.permalink;
    if (out.videoId) metadata.facebookVideoId = out.videoId;
    if (out.postId) metadata.tiktokPostId = out.postId; // public video id for analytics
    if (out.recovered) {
      metadata.recovered = true;
      metadata.recoveredContainerId = out.containerId;
      // When we recovered the publish via container reconciliation we do NOT
      // know Meta's real publication time — record only when WE reconciled it.
      metadata.reconciledAt = new Date().toISOString();
    }

    await prisma.$transaction([
      prisma.publishingResult.create({
        data: {
          publishJobId: job.id,
          providerPostId: out.providerPostId, // null for a recovered publish
          // publishedAt is the ACTUAL publication time. A recovered publish has
          // an unknown real time, so it stays null (never fabricated); so does a
          // Facebook native-scheduled post that hasn't gone live yet.
          publishedAt: out.recovered || nativeScheduled ? null : out.publishedAt ?? new Date(),
          responseMetadata: Object.keys(metadata).length ? (metadata as Prisma.InputJsonValue) : undefined,
        },
      }),
      prisma.publishJob.update({
        where: { id: job.id },
        data: { status: "SUCCEEDED", phase: out.recovered ? "recovered" : "confirmed", lastError: null },
      }),
      prisma.postTarget.update({
        where: { id: target.id },
        data: { status: successTargetStatus(account.provider, options.scheduledAt) },
      }),
    ]);

    await recomputePostStatus(prisma, target.postId);
    return { status: out.recovered ? "recovered" : "succeeded" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Classify: permanent (don't retry), retryable (BullMQ backoff), ambiguous
    // (reconcile — handled inline above, so here it is treated as retryable only
    // for non-publish steps).
    const outcome = instagram.classifyPublishOutcome(err);
    // An expired or revoked Facebook/Instagram token: mark the account so the UI
    // asks the user to reconnect, instead of retrying with a dead token.
    if (err instanceof facebook.FacebookError && err.code === 190) {
      await prisma.socialAccount.update({ where: { id: account.id }, data: { status: "EXPIRED" } }).catch(() => undefined);
    }
    await prisma.publishAttempt.create({
      data: { publishJobId: job.id, attemptNumber: job.attempts + 1, error: message },
    });
    await prisma.publishJob.update({
      where: { id: job.id },
      data: { status: "FAILED", lastError: message },
    });
    await prisma.postTarget.update({ where: { id: target.id }, data: { status: "FAILED" } });
    await recomputePostStatus(prisma, target.postId);
    // Rethrow retryable errors so BullMQ schedules a bounded, backed-off retry.
    if (outcome === "retryable") throw err;
    return { status: "failed", error: message };
  }
}

/**
 * Upload a native Facebook video/reel and confirm Facebook processed it.
 *
 * Phases on the job make it crash- and retry-safe:
 *  - "fb_upload_started": the upload request may have reached Facebook. On a
 *    re-run we look the video up instead of uploading again.
 *  - "fb_processing" + providerContainerId = video id: uploaded; only confirm.
 * A definitive 4xx rejection resets the phase so a retry may upload again. An
 * unclear result (network error, timeout, 5xx) is resolved by lookup, else the
 * job is parked for reconciliation — never blindly re-uploaded.
 */
async function publishFacebookNativeVideo(
  prisma: PrismaClient,
  job: { id: string; phase: string | null; providerContainerId: string | null; status: string },
  input: facebook.PublishInput,
  postCreatedAt: Date,
): Promise<{ kind: "ok"; out: PublishOutcome } | { kind: "reconcile"; message: string; videoId?: string }> {
  const sinceUnix = Math.floor(postCreatedAt.getTime() / 1000) - 300;
  const lookup = () =>
    facebook
      .findRecentPageVideo(input.pageId, input.pageToken, { sinceUnix, description: input.caption, title: input.title })
      .catch(() => null);

  let videoId = job.providerContainerId;
  if (!videoId && (job.phase === "fb_upload_started" || job.phase === "ambiguous")) {
    const found = await lookup();
    if (!found) {
      return { kind: "reconcile", message: "An earlier upload attempt may have reached Facebook and no matching video was found yet. Left for reconciliation to avoid a duplicate video." };
    }
    videoId = found.id;
  }

  if (!videoId) {
    await prisma.publishJob.update({ where: { id: job.id }, data: { phase: "fb_upload_started", providerContainerId: null } });
    try {
      const r = await facebook.publish(input);
      videoId = r.videoId ?? r.providerPostId;
    } catch (err) {
      const definite = err instanceof facebook.FacebookError && err.httpStatus !== undefined && err.httpStatus < 500;
      if (definite) {
        await prisma.publishJob.update({ where: { id: job.id }, data: { phase: null } });
        throw err; // Facebook did not accept the upload; classified retryable/permanent by the caller
      }
      const found = await lookup();
      if (!found) {
        const why = err instanceof Error ? err.message : String(err);
        return { kind: "reconcile", message: `Upload result unknown (${why}). Left for reconciliation instead of uploading again.` };
      }
      videoId = found.id;
    }
    await prisma.publishJob.update({ where: { id: job.id }, data: { phase: "fb_processing", providerContainerId: videoId } });
  }

  const st = await waitForFacebookVideo(
    videoId,
    input.pageToken,
    job.status === "NEEDS_RECONCILIATION" ? 0 : undefined,
  );
  if (st.state === "error") {
    throw new facebook.FacebookError(`Facebook couldn't process the video: ${st.errorMessage}`); // permanent
  }
  if (st.state === "pending") {
    return { kind: "reconcile", videoId, message: "Facebook is still processing the video. It will be confirmed when rechecked." };
  }
  return {
    kind: "ok",
    out: {
      providerPostId: videoId,
      videoId,
      permalink: st.permalink,
      publishedAt: !input.scheduledAt && st.createdTime ? new Date(st.createdTime) : undefined,
    },
  };
}

/** Poll until Facebook finishes processing (or gives up after FB_VIDEO_CONFIRM_MS). */
async function waitForFacebookVideo(videoId: string, token: string, maxWaitMs?: number): Promise<facebook.VideoState> {
  const deadline = Date.now() + (maxWaitMs ?? Number(process.env.FB_VIDEO_CONFIRM_MS ?? 15 * 60_000));
  const every = Number(process.env.FB_VIDEO_POLL_MS ?? 10_000);
  let last: facebook.VideoState = { state: "pending", videoStatus: "unknown" };
  for (;;) {
    try {
      last = await facebook.getVideoStatus(videoId, token);
      if (last.state !== "pending") return last;
    } catch {
      /* transient status read failure — keep polling until the deadline */
    }
    if (Date.now() + every > deadline) return last;
    await new Promise((r) => setTimeout(r, every));
  }
}

/** Roll the per-target outcomes up into the parent post's status. */
async function recomputePostStatus(prisma: PrismaClient, postId: string): Promise<void> {
  const targets = await prisma.postTarget.findMany({ where: { postId } });
  const statuses = targets.map((t) => t.status);
  const anyPublished = statuses.includes("PUBLISHED");
  const anyFailed = statuses.includes("FAILED");
  const allTerminal = statuses.every((s) =>
    ["PUBLISHED", "FAILED", "SCHEDULED", "CANCELED"].includes(s),
  );
  let status: "PUBLISHED" | "PARTIALLY_PUBLISHED" | "FAILED" | "PROCESSING" | "SCHEDULED";
  if (!allTerminal) status = "PROCESSING";
  else if (anyPublished && anyFailed) status = "PARTIALLY_PUBLISHED";
  else if (anyPublished) status = "PUBLISHED";
  else if (statuses.every((s) => s === "SCHEDULED")) status = "SCHEDULED";
  else status = "FAILED";
  await prisma.post.update({ where: { id: postId }, data: { status } });
}
