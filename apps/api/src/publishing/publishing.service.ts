import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { randomToken, decryptSecret, facebook } from "@socialflow/shared";
import { validateCarousel, needsWorkerDelay, canRetryTarget, resolvePublishingFormat, validateFormatCapability, type CarouselPlatform, type MediaType, type PublishingPlatform } from "@socialflow/shared";
import type { Prisma } from "@socialflow/database";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { EntitlementsService } from "../billing/entitlements.service";
import { QueueService } from "../queue/queue.service";
import { CreatePostDto, UpdatePostDto, type PostKind } from "./dto";

/** Job states meaning the post was already handed to the provider. */
const DISPATCHED_JOB = new Set(["SUCCEEDED", "PROCESSING", "NEEDS_RECONCILIATION"]);
const POST_STATUSES = new Set(["DRAFT", "PENDING", "SCHEDULED", "PROCESSING", "PUBLISHED", "PARTIALLY_PUBLISHED", "FAILED", "CANCELED"]);
export type PostListFilter = { q?: string; profileId?: string; kind?: string; status?: string; from?: string; to?: string; before?: string; limit?: string };
type PostWithTargets = Prisma.PostGetPayload<{
  include: {
    media: { select: { id: true } };
    targets: { include: { socialProfile: { include: { socialAccount: { select: { provider: true } } } }; job: { include: { result: true } } } };
  };
}>;

const MIN_SCHEDULE_AHEAD_S = 10 * 60;
// Platforms with a working publishing adapter today. Others are rejected with a
// clear message instead of faking success.
const PUBLISHABLE = new Set(["FACEBOOK", "INSTAGRAM", "YOUTUBE", "TIKTOK"]);
// Providers that only accept a single video post.
const VIDEO_ONLY = new Set(["YOUTUBE", "TIKTOK"]);
const PLATFORM_KEY: Record<string, CarouselPlatform> = {
  FACEBOOK: "facebook", INSTAGRAM: "instagram", TIKTOK: "tiktok", YOUTUBE: "youtube",
};
// 0 means the kind cannot be scheduled (stories publish immediately).
const MAX_SCHEDULE_AHEAD_S: Record<PostKind, number> = {
  video: 180 * 86400,
  reel: 30 * 86400,
  photos: 30 * 86400,
  text: 30 * 86400,
  carousel: 30 * 86400,
  story: 0,
};

@Injectable()
export class PublishingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly entitlements: EntitlementsService,
    private readonly queue: QueueService,
  ) {}

  private validateShape(dto: CreatePostDto): void {
    const media = dto.mediaAssetIds ?? [];
    if ((dto.kind === "video" || dto.kind === "reel") && media.length !== 1) {
      throw new BadRequestException(`${dto.kind} requires exactly one media file`);
    }
    if (dto.kind === "photos" && (media.length < 1 || media.length > 10)) {
      throw new BadRequestException("photos requires 1 to 10 media files");
    }
    if (dto.kind === "story" && media.length !== 1) {
      throw new BadRequestException("a story requires exactly one photo or video");
    }
    if (dto.kind !== "carousel" && dto.cards?.length) {
      throw new BadRequestException("Link cards can only be used with carousel posts");
    }
    if (dto.kind === "carousel") {
      const mediaCount = dto.mediaAssetIds?.length ?? 0;
      const cardCount = dto.cards?.length ?? 0;
      if (mediaCount > 0 && cardCount > 0) {
        throw new BadRequestException("Choose either media carousel items or link cards, not both");
      }
      if (mediaCount < 2 && cardCount < 2) {
        throw new BadRequestException("a carousel needs at least 2 slides (media) or 2 link cards");
      }
      if (mediaCount > 10) throw new BadRequestException("a carousel allows at most 10 slides");
    }
    if (dto.kind === "text" && !dto.caption?.trim() && !dto.link?.trim()) {
      throw new BadRequestException("text posts need a caption or a link");
    }
    if (dto.scheduledAt !== undefined) {
      if (MAX_SCHEDULE_AHEAD_S[dto.kind] === 0) {
        throw new BadRequestException(`${dto.kind} posts cannot be scheduled`);
      }
      const now = Math.floor(Date.now() / 1000);
      if (dto.scheduledAt < now + MIN_SCHEDULE_AHEAD_S) {
        throw new BadRequestException("scheduledAt must be at least 10 minutes ahead");
      }
      if (dto.scheduledAt > now + MAX_SCHEDULE_AHEAD_S[dto.kind]) {
        throw new BadRequestException("scheduledAt is too far ahead for this post type");
      }
    }
  }

  async createPost(workspaceId: string, userId: string, dto: CreatePostDto) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const profiles = await this.prisma.socialProfile.findMany({
      where: { id: { in: dto.socialProfileIds }, socialAccount: { workspaceId, status: { not: "REMOVED" } } },
      include: { socialAccount: true },
    });
    if (profiles.length !== dto.socialProfileIds.length) {
      throw new BadRequestException("One or more targets are not in this workspace");
    }

    const mediaIds = dto.mediaAssetIds ?? [];
    let mediaTypes: MediaType[] = [];
    if (mediaIds.length) {
      const assets = await this.prisma.mediaAsset.findMany({
        where: { id: { in: mediaIds }, workspaceId, status: "READY" },
        select: { id: true, mimeType: true },
      });
      if (assets.length !== mediaIds.length) {
        throw new BadRequestException("One or more media files are missing or not ready");
      }
      // Preserve the editor's slide order for type validation.
      const allowedImageMime = new Set(["image/jpeg", "image/png", "image/gif"]);
      const allowedVideoMime = new Set(["video/mp4", "video/quicktime", "video/webm"]);
      for (const asset of assets) {
        if (!allowedImageMime.has(asset.mimeType) && !allowedVideoMime.has(asset.mimeType)) {
          throw new BadRequestException(`Unsupported media MIME type: ${asset.mimeType}`);
        }
      }
      const typeById = new Map(
        assets.map((asset) => [
          asset.id,
          allowedImageMime.has(asset.mimeType) ? "image" : "video",
        ] as const),
      );
      mediaTypes = mediaIds.map((id) => typeById.get(id) as MediaType);
    }

    // Resolve and validate a format independently for each selected profile.
    // targetKinds is additive; legacy clients continue using dto.kind.
    const kindByProfile = new Map<string, PostKind>();
    const mediaCarouselByProfile = new Map<string, boolean>();
    for (const [profileId, requestedKind] of Object.entries(dto.targetKinds ?? {})) {
      if (!dto.socialProfileIds.includes(profileId) || !(["text", "photos", "video", "reel", "story", "carousel"] as string[]).includes(requestedKind)) {
        throw new BadRequestException("targetKinds contains an unknown profile or unsupported post kind.");
      }
    }
    for (const profile of profiles) {
      const targetKind = dto.targetKinds?.[profile.id] ?? dto.kind;
      this.validateShape({ ...dto, kind: targetKind });
      const providerName = profile.socialAccount.provider;
      if (providerName === "FACEBOOK" || providerName === "INSTAGRAM") {
        const metadata = profile.metadata && typeof profile.metadata === "object" && !Array.isArray(profile.metadata)
          ? profile.metadata as Record<string, unknown>
          : {};
        const pageTasks = Array.isArray(metadata.pageTasks)
          ? metadata.pageTasks.filter((task): task is string => typeof task === "string")
          : null;
        // Older connections have no task snapshot; preserve their existing behavior.
        // For newly inspected Pages, enforce Meta's explicit CREATE_CONTENT task.
        if (pageTasks && !pageTasks.includes("CREATE_CONTENT")) {
          throw new BadRequestException(profile.name + ": this Meta Page has no CREATE_CONTENT task, so publishing is not available for this connection.");
        }
      }
      if (!PUBLISHABLE.has(providerName)) throw new BadRequestException("Publishing to " + providerName + " is not implemented yet.");
      if (VIDEO_ONLY.has(providerName) && ((targetKind !== "video" && targetKind !== "reel") || mediaIds.length !== 1 || mediaTypes[0] !== "video")) {
        const label = providerName === "TIKTOK" ? "TikTok" : "YouTube";
        throw new BadRequestException(label + " targets require exactly one video file and a video or reel format.");
      }
      const publishingFormat = resolvePublishingFormat({ kind: targetKind, mediaCount: mediaIds.length, cardCount: dto.cards?.length ?? 0 });
      const validation = validateFormatCapability(providerName as PublishingPlatform, publishingFormat, mediaTypes);
      if (!validation.ok) throw new BadRequestException(profile.name + ": " + validation.errors.join(" "));
      if ((targetKind === "video" || targetKind === "reel") && (mediaTypes.length !== 1 || mediaTypes[0] !== "video")) {
        throw new BadRequestException(profile.name + ": video and reel formats need exactly one video file.");
      }
      const isMediaCarousel = targetKind === "carousel" && mediaIds.length >= 2;
      if (isMediaCarousel) {
        const key = PLATFORM_KEY[providerName];
        if (key) {
          const v = validateCarousel(key, mediaTypes.map((type) => ({ type })));
          if (!v.ok) throw new BadRequestException(profile.name + ": " + v.errors.join(" "));
        }
      }
      kindByProfile.set(profile.id, targetKind);
      mediaCarouselByProfile.set(profile.id, isMediaCarousel);
    }
    const draft = !!dto.draft;
    if (!draft) {
      await this.entitlements.assertWithinMonthlyLimit(workspaceId, "monthly_posts", profiles.length);
    }
    const liveStatus = dto.scheduledAt ? "SCHEDULED" : "PENDING";

    const post = await this.prisma.$transaction(async (tx) => {
      const created = await tx.post.create({
        data: {
          workspaceId,
          createdById: userId,
          caption: dto.caption ?? null,
          status: draft ? "DRAFT" : liveStatus,
          media: {
            create: mediaIds.map((id, position) => ({ mediaAssetId: id, position })),
          },
          targets: {
            create: profiles.map((p) => ({
              socialProfileId: p.id,
              status: draft ? "DRAFT" : liveStatus,
              providerOptions: {
                kind: kindByProfile.get(p.id) ?? dto.kind,
                carouselMode: mediaCarouselByProfile.get(p.id) ? "media" : ((kindByProfile.get(p.id) ?? dto.kind) === "carousel" && dto.cards ? "link" : null),
                title: dto.title ?? null,
                youtubePrivacy: dto.youtubePrivacy ?? "public",
                link: dto.link ?? null,
                cta: dto.cta ?? null,
                cards: dto.cards ?? null,
                firstComment: dto.scheduledAt ? null : dto.firstComment ?? null,
                scheduledAt: dto.scheduledAt ?? null,
              } as Prisma.InputJsonValue,
            })),
          },
        },
        include: { targets: true },
      });
      if (!draft) {
        // Provider → how scheduling is realised. Facebook schedules natively, so
        // its job is enqueued immediately (no BullMQ delay) and FB holds the
        // post; every other provider is delayed by the worker until the time.
        const providerByProfile = new Map(
          profiles.map((p) => [p.id, p.socialAccount.provider] as const),
        );
        for (const target of created.targets) {
          const provider = providerByProfile.get(target.socialProfileId) ?? "";
          // Scheduled: the provider (Facebook, YouTube) or the worker holds it. Publish now with a
          // batch delay: the queue holds it for startDelaySeconds — never the browser.
          const delayUntil = needsWorkerDelay(provider, dto.scheduledAt)
            ? new Date(dto.scheduledAt! * 1000)
            : !dto.scheduledAt && dto.startDelaySeconds
              ? new Date(Date.now() + dto.startDelaySeconds * 1000)
              : null;
          await tx.publishJob.create({
            data: {
              postTargetId: target.id,
              status: "QUEUED",
              scheduledAt: delayUntil,
              idempotencyKey: `pt_${target.id}_${randomToken(8)}`,
            },
          });
        }
      }
      return created;
    });

    if (draft) {
      return { id: post.id, status: post.status, targets: post.targets.length };
    }

    await this.entitlements.recordUsage(workspaceId, "monthly_posts", profiles.length);
    await this.enqueueJobsFor(post.id, dto.scheduledAt ?? null);
    return { id: post.id, status: post.status, targets: post.targets.length };
  }

  /** Enqueue every publish job for a post (used by create and publish-draft). */
  private async enqueueJobsFor(postId: string, scheduledAt: number | null): Promise<void> {
    const jobs = await this.prisma.publishJob.findMany({ where: { postTarget: { postId } } });
    for (const job of jobs) {
      const delayMs = job.scheduledAt ? Math.max(0, job.scheduledAt.getTime() - Date.now()) : 0;
      await this.queue.enqueuePublish(
        { publishJobId: job.id },
        { delayMs, idempotencyKey: job.idempotencyKey },
      );
    }
    void scheduledAt;
  }

  /** Publish (or schedule) an existing draft: creates jobs and enqueues them. */
  async publishDraft(workspaceId: string, userId: string, postId: string, scheduledAt?: number) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const post = await this.prisma.post.findFirst({
      where: { id: postId, workspaceId, status: "DRAFT" },
      include: { targets: { include: { socialProfile: { include: { socialAccount: true } } } } },
    });
    if (!post) throw new NotFoundException("Draft not found");
    if (scheduledAt !== undefined && !(scheduledAt >= Math.floor(Date.now() / 1000) + MIN_SCHEDULE_AHEAD_S)) {
      throw new BadRequestException("scheduledAt must be at least 10 minutes ahead");
    }
    await this.entitlements.assertWithinMonthlyLimit(workspaceId, "monthly_posts", post.targets.length);
    const status = scheduledAt ? "SCHEDULED" : "PENDING";
    await this.prisma.$transaction(async (tx) => {
      await tx.post.update({ where: { id: post.id }, data: { status } });
      for (const target of post.targets) {
        await tx.postTarget.update({ where: { id: target.id }, data: { status } });
        const provider = target.socialProfile.socialAccount.provider;
        const delayUntil = needsWorkerDelay(provider, scheduledAt) ? new Date(scheduledAt! * 1000) : null;
        await tx.publishJob.create({
          data: {
            postTargetId: target.id,
            status: "QUEUED",
            scheduledAt: delayUntil,
            idempotencyKey: `pt_${target.id}_${randomToken(8)}`,
          },
        });
      }
    });
    await this.entitlements.recordUsage(workspaceId, "monthly_posts", post.targets.length);
    await this.enqueueJobsFor(post.id, scheduledAt ?? null);
    return { id: post.id, status };
  }

  /** Duplicate a post (and its media + targets) as a new draft. */
  async duplicate(workspaceId: string, userId: string, postId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const src = await this.prisma.post.findFirst({
      where: { id: postId, workspaceId },
      include: { media: true, targets: true },
    });
    if (!src) throw new NotFoundException("Post not found");
    const copy = await this.prisma.post.create({
      data: {
        workspaceId,
        createdById: userId,
        caption: src.caption,
        status: "DRAFT",
        media: { create: src.media.map((m) => ({ mediaAssetId: m.mediaAssetId, position: m.position })) },
        targets: {
          create: src.targets.map((t) => ({
            socialProfileId: t.socialProfileId,
            status: "DRAFT",
            providerOptions: t.providerOptions ?? undefined,
          })),
        },
      },
    });
    return { id: copy.id, status: copy.status };
  }

  /** Shape shared by the list and the detail view: per-Page results plus what the user may do next. */
  private viewPost(p: PostWithTargets) {
    const opts = (p.targets[0]?.providerOptions ?? {}) as Record<string, unknown>;
    const dispatched = p.targets.some((t) => t.job && DISPATCHED_JOB.has(t.job.status));
    const targets = p.targets.map((t) => {
      const meta = (t.job?.result?.responseMetadata ?? {}) as Record<string, unknown>;
      const providerPostId = t.job?.result?.providerPostId ?? null;
      return {
        id: t.id,
        profileId: t.socialProfileId,
        profile: t.socialProfile.name,
        provider: t.socialProfile.socialAccount.provider,
        status: t.status,
        jobStatus: t.job?.status ?? null,
        error: t.job?.lastError ?? null,
        attempts: t.job?.attempts ?? 0,
        providerPostId,
        permalink: typeof meta.permalink === "string" ? meta.permalink : null,
        publishedAt: t.job?.result?.publishedAt?.toISOString() ?? null,
        canRetry: canRetryTarget({ targetStatus: t.status, jobStatus: t.job?.status ?? null, phase: t.job?.phase ?? null, providerPostId }),
        needsReconciliation: t.job?.status === "NEEDS_RECONCILIATION",
      };
    });
    const scheduledAt = typeof opts.scheduledAt === "number" ? opts.scheduledAt : null;
    return {
      id: p.id,
      status: p.status,
      caption: p.caption,
      kind: typeof opts.kind === "string" ? opts.kind : null,
      link: typeof opts.link === "string" ? opts.link : null,
      title: typeof opts.title === "string" ? opts.title : null,
      firstComment: typeof opts.firstComment === "string" ? opts.firstComment : null,
      scheduledAt,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      targetCount: p.targets.length,
      mediaCount: p.media.length,
      targets,
      canEdit: p.status === "DRAFT" || (p.status === "SCHEDULED" && !dispatched),
      canCancel: (p.status === "SCHEDULED" || p.status === "PENDING") && !dispatched,
      canPublish: p.status === "DRAFT",
      canRetry: targets.some((t) => t.canRetry),
    };
  }

  private readonly postInclude = {
    media: { select: { id: true } },
    targets: {
      include: {
        socialProfile: { include: { socialAccount: { select: { provider: true } } } },
        job: { include: { result: true } },
      },
    },
  } as const;

  async getPost(workspaceId: string, userId: string, postId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const post = await this.prisma.post.findFirst({ where: { id: postId, workspaceId }, include: this.postInclude });
    if (!post) throw new NotFoundException("Post not found");
    return this.viewPost(post as PostWithTargets);
  }

  /**
   * This workspace's posts, newest first. Filters: caption text, Page, post
   * type, status, created between from/to (unix seconds). `before` (ISO date of
   * the last item) pages through; `limit` 1–100 (default 50).
   */
  async listPosts(workspaceId: string, userId: string, f: PostListFilter = {}) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const statuses = (f.status ?? "").split(",").map((x) => x.trim().toUpperCase()).filter((x) => POST_STATUSES.has(x));
    const created: Prisma.DateTimeFilter = {};
    if (f.from && Number.isFinite(Number(f.from))) created.gte = new Date(Number(f.from) * 1000);
    if (f.to && Number.isFinite(Number(f.to))) created.lte = new Date(Number(f.to) * 1000);
    if (f.before && !Number.isNaN(Date.parse(f.before))) created.lt = new Date(f.before);
    const where: Prisma.PostWhereInput = {
      workspaceId,
      ...(statuses.length ? { status: { in: statuses as never } } : {}),
      ...(Object.keys(created).length ? { createdAt: created } : {}),
      ...(f.q?.trim() ? { caption: { contains: f.q.trim().slice(0, 200), mode: "insensitive" } } : {}),
      ...(f.profileId || f.kind
        ? { targets: { some: {
            ...(f.profileId ? { socialProfileId: f.profileId } : {}),
            ...(f.kind ? { providerOptions: { path: ["kind"], equals: f.kind.slice(0, 20) } } : {}),
          } } }
        : {}),
    };
    const limit = Math.min(100, Math.max(1, Number(f.limit) || 50));
    const posts = await this.prisma.post.findMany({ where, orderBy: { createdAt: "desc" }, take: limit, include: this.postInclude });
    return posts.map((p) => this.viewPost(p as PostWithTargets));
  }

  /**
   * Edit a draft, or a scheduled post that hasn't been handed to a provider yet.
   * (Facebook holds natively scheduled posts itself; those can't be edited here.)
   */
  async updatePost(workspaceId: string, userId: string, postId: string, dto: UpdatePostDto) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const post = await this.prisma.post.findFirst({ where: { id: postId, workspaceId }, include: this.postInclude });
    if (!post) throw new NotFoundException("Post not found");
    const view = this.viewPost(post as PostWithTargets);
    if (!view.canEdit) {
      throw new BadRequestException(
        post.status === "SCHEDULED"
          ? "This scheduled post was already handed to Facebook, which now holds it. Delete it in Page posts and create a new one."
          : `A ${post.status.toLowerCase().replace(/_/g, " ")} post can't be edited. Duplicate it to make a new draft.`,
      );
    }
    await this.prisma.$transaction(async (tx) => {
      if (dto.caption !== undefined) await tx.post.update({ where: { id: post.id }, data: { caption: dto.caption } });
      for (const t of post.targets) {
        const opts = { ...((t.providerOptions ?? {}) as Record<string, unknown>) };
        if (dto.link !== undefined) opts.link = dto.link || null;
        if (dto.title !== undefined) opts.title = dto.title || null;
        if (dto.firstComment !== undefined) opts.firstComment = opts.scheduledAt ? null : dto.firstComment || null;
        await tx.postTarget.update({ where: { id: t.id }, data: { providerOptions: opts as Prisma.InputJsonValue } });
      }
    });
    await this.audit(workspaceId, userId, "post.edit", post.id, { fields: Object.keys(dto) });
    return this.getPost(workspaceId, userId, post.id);
  }

  /**
   * Send failed Pages again. Only Pages whose job failed cleanly are retried —
   * never one where a publish request may already have reached Facebook — so a
   * Page that already has the post can't get it twice.
   */
  async retryFailed(workspaceId: string, userId: string, postId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const post = await this.prisma.post.findFirst({ where: { id: postId, workspaceId }, include: this.postInclude });
    if (!post) throw new NotFoundException("Post not found");
    const view = this.viewPost(post as PostWithTargets);
    const retry = post.targets.filter((t) => view.targets.find((v) => v.id === t.id)?.canRetry);
    if (!retry.length) {
      throw new BadRequestException(
        view.targets.some((t) => t.needsReconciliation)
          ? "Nothing can be retried safely: Facebook may already have this post. It is being checked automatically."
          : "No failed Pages to retry.",
      );
    }
    const nowS = Math.floor(Date.now() / 1000);
    const queued: { id: string; key: string }[] = [];
    await this.prisma.$transaction(async (tx) => {
      for (const t of retry) {
        const opts = { ...((t.providerOptions ?? {}) as Record<string, unknown>) };
        // A schedule time that has passed (or is too close) would be refused: publish now instead.
        if (typeof opts.scheduledAt === "number" && opts.scheduledAt < nowS + MIN_SCHEDULE_AHEAD_S) opts.scheduledAt = null;
        const key = `pt_${t.id}_${randomToken(8)}`;
        // Only a job that is still FAILED is reset (a concurrent retry finds nothing).
        const r = await tx.publishJob.updateMany({
          where: { id: t.job!.id, status: "FAILED" },
          data: { status: "QUEUED", idempotencyKey: key, lastError: null, phase: null, phaseAt: null, providerContainerId: null, scheduledAt: null },
        });
        if (r.count !== 1) continue;
        await tx.postTarget.update({ where: { id: t.id }, data: { status: "PENDING", providerOptions: opts as Prisma.InputJsonValue } });
        queued.push({ id: t.job!.id, key });
      }
      if (queued.length) await tx.post.update({ where: { id: post.id }, data: { status: "PROCESSING" } });
    });
    for (const q of queued) await this.queue.enqueuePublish({ publishJobId: q.id }, { idempotencyKey: q.key });
    await this.audit(workspaceId, userId, "post.retry", post.id, { pages: queued.length });
    return { id: post.id, retried: queued.length };
  }

  private async audit(workspaceId: string, actorId: string, action: string, resourceId: string, metadata: Record<string, unknown>) {
    await this.prisma.auditLog
      .create({ data: { workspaceId, actorId, action, resource: "post", resourceId, metadata: metadata as Prisma.InputJsonValue } })
      .catch(() => undefined);
  }

  /* ----- provider-side post management (list / delete on Facebook) ----- */

  private async pageTokenFor(workspaceId: string, profileId: string) {
    const profile = await this.prisma.socialProfile.findFirst({
      where: { id: profileId, socialAccount: { workspaceId } },
      include: { socialAccount: true },
    });
    if (!profile) throw new NotFoundException("Page not found");
    const meta = (profile.metadata ?? {}) as { tokenCiphertext?: string };
    if (!meta.tokenCiphertext) throw new BadRequestException("Reconnect this account");
    return {
      provider: profile.socialAccount.provider as string,
      providerProfileId: profile.providerProfileId,
      token: decryptSecret(meta.tokenCiphertext),
    };
  }

  async listProviderPosts(
    workspaceId: string,
    userId: string,
    profileId: string,
    type: "published" | "scheduled",
    after?: string,
  ) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const p = await this.pageTokenFor(workspaceId, profileId);
    if (p.provider !== "FACEBOOK") {
      throw new BadRequestException("Listing is only supported for Facebook Pages");
    }
    return facebook.listPosts(p.providerProfileId, p.token, type, after);
  }

  async deleteProviderPosts(
    workspaceId: string,
    userId: string,
    profileId: string,
    postIds: string[],
  ) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const p = await this.pageTokenFor(workspaceId, profileId);
    const failed: { id: string; error: string }[] = [];
    for (const id of postIds.slice(0, 100)) {
      try {
        await facebook.deletePost(id, p.token);
      } catch (err) {
        failed.push({ id, error: err instanceof Error ? err.message : "Delete failed" });
      }
    }
    return { deleted: postIds.length - failed.length, failed };
  }
}
