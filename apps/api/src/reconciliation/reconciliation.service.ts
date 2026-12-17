import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { decryptSecret, facebook, instagram } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { QueueService } from "../queue/queue.service";

/** Phases whose status check runs in the worker (shared with automatic reconciliation). */
const WORKER_CHECKED_PHASES = new Set(["fb_post_started", "yt_upload_started", "tt_publish_started"]);

type RecheckResult = {
  jobId: string;
  reconciled: boolean;
  providerStatus: string;
  status: string;
  alreadyRecovered?: boolean;
};

const JOB_INCLUDE = {
  result: true,
  postTarget: {
    include: {
      post: { select: { id: true, caption: true, status: true, workspaceId: true, createdAt: true } },
      socialProfile: { include: { socialAccount: true } },
    },
  },
} as const;

/**
 * Admin workflow for jobs parked in NEEDS_RECONCILIATION (ambiguous Instagram
 * publishes and Facebook native videos here; Facebook feed posts, YouTube and
 * TikTok via a queued worker status check). An authorized admin re-checks the provider's status; only if Meta
 * confirms PUBLISHED is a recovered state recorded. It NEVER calls media_publish
 * (no "publish again" path), never returns access tokens, and never fabricates a
 * publication timestamp. The recovery transition is idempotent and
 * concurrency-safe: only one recheck can win, repeats return a stable result.
 *
 * Workspace admins operate within their workspace; platform admins (admin
 * dashboard) use the *Any variants that span workspaces.
 */
@Injectable()
export class ReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly queue?: QueueService,
  ) {}

  /* ---------------- workspace-admin scoped ---------------- */

  async list(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    return this.listWhere({ postTarget: { post: { workspaceId } } });
  }

  async get(workspaceId: string, userId: string, jobId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const job = await this.loadWhere({ id: jobId, postTarget: { post: { workspaceId } } });
    return this.view(job);
  }

  async recheck(workspaceId: string, userId: string, jobId: string): Promise<RecheckResult> {
    await this.workspaces.requireMember(workspaceId, userId, "ADMIN");
    const job = await this.loadWhere({ id: jobId, postTarget: { post: { workspaceId } } });
    return this.recheckJob(job, userId);
  }

  /* ---------------- platform-admin (all workspaces) ---------------- */

  async listAll() {
    return this.listWhere({});
  }

  async getAny(jobId: string) {
    return this.view(await this.loadWhere({ id: jobId }));
  }

  async recheckAny(jobId: string, actorId: string): Promise<RecheckResult> {
    const job = await this.loadWhere({ id: jobId });
    return this.recheckJob(job, actorId);
  }

  /* ---------------- core (authorization already enforced) ---------------- */

  private async recheckJob(job: any, actorId: string): Promise<RecheckResult> {
    // Idempotent: a job already recovered returns a stable result, never a 500.
    if (job.status === "SUCCEEDED") {
      return { jobId: job.id, reconciled: true, providerStatus: "PUBLISHED", status: "SUCCEEDED", alreadyRecovered: true };
    }
    if (job.status !== "NEEDS_RECONCILIATION") {
      throw new BadRequestException("This job is not awaiting reconciliation.");
    }
    const containerId = job.providerContainerId;
    const profile = job.postTarget.socialProfile;
    if (WORKER_CHECKED_PHASES.has(job.phase)) {
      // Facebook feed posts, YouTube uploads and TikTok publishes are checked by
      // the worker's phase-aware processor; queue that check now.
      if (!this.queue) throw new BadRequestException("The publishing queue is unavailable.");
      await this.queue.enqueueReconcile(job.id);
      return { jobId: job.id, reconciled: false, providerStatus: "CHECK_QUEUED", status: "NEEDS_RECONCILIATION" };
    }
    if (profile.socialAccount.provider === "FACEBOOK") return this.recheckFacebookVideo(job, actorId);
    if (profile.socialAccount.provider !== "INSTAGRAM" || !containerId) {
      throw new BadRequestException("This job has no Instagram container to reconcile.");
    }
    const meta = (profile.metadata ?? {}) as { tokenCiphertext?: string };
    if (!meta.tokenCiphertext) throw new BadRequestException("Reconnect this account to reconcile.");
    const token = decryptSecret(meta.tokenCiphertext); // used locally only; never returned

    let providerStatus: string;
    try {
      providerStatus = await instagram.getContainerStatus(containerId, token);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Provider status check failed";
      await this.prisma.publishJob.update({ where: { id: job.id }, data: { lastError: message } });
      return { jobId: job.id, reconciled: false, providerStatus: "UNKNOWN", status: "NEEDS_RECONCILIATION" };
    }

    if (providerStatus === "PUBLISHED") {
      const won = await this.commitRecovery(job, containerId, actorId);
      if (!won) {
        // A concurrent recheck already recovered it — stable, not an error.
        return { jobId: job.id, reconciled: true, providerStatus, status: "SUCCEEDED", alreadyRecovered: true };
      }
      await this.recomputePostStatus(job.postTarget.postId);
      return { jobId: job.id, reconciled: true, providerStatus, status: "SUCCEEDED" };
    }

    await this.prisma.publishJob.update({
      where: { id: job.id },
      data: { lastError: `Provider status ${providerStatus}; still unresolved.` },
    });
    return { jobId: job.id, reconciled: false, providerStatus, status: "NEEDS_RECONCILIATION" };
  }

  /**
   * Facebook native video: confirm the uploaded video (or find the upload whose
   * result was unclear) via the Graph API. Never uploads again. Unlike an IG
   * container, Facebook returns the real video id, permalink and creation time,
   * so those are stored as-is.
   */
  private async recheckFacebookVideo(job: any, actorId: string): Promise<RecheckResult> {
    const profile = job.postTarget.socialProfile;
    const meta = (profile.metadata ?? {}) as { tokenCiphertext?: string };
    if (!meta.tokenCiphertext) throw new BadRequestException("Reconnect this account to reconcile.");
    const token = decryptSecret(meta.tokenCiphertext);
    const options = (job.postTarget.providerOptions ?? {}) as { title?: string | null; scheduledAt?: number | null };

    let videoId: string | null = job.providerContainerId;
    try {
      if (!videoId) {
        const found = await facebook.findRecentPageVideo(profile.providerProfileId, token, {
          sinceUnix: Math.floor(new Date(job.postTarget.post.createdAt).getTime() / 1000) - 300,
          description: job.postTarget.post.caption ?? undefined,
          title: options.title ?? undefined,
        });
        if (!found) {
          await this.prisma.publishJob.update({ where: { id: job.id }, data: { lastError: "No matching video found on the Page yet; still unresolved." } });
          return { jobId: job.id, reconciled: false, providerStatus: "NOT_FOUND", status: "NEEDS_RECONCILIATION" };
        }
        videoId = found.id;
        await this.prisma.publishJob.update({ where: { id: job.id }, data: { providerContainerId: videoId } });
      }
      const st = await facebook.getVideoStatus(videoId, token);
      if (st.state === "error") {
        const message = `Facebook couldn't process the video: ${st.errorMessage}`;
        const claim = await this.prisma.publishJob.updateMany({
          where: { id: job.id, status: "NEEDS_RECONCILIATION" },
          data: { status: "FAILED", lastError: message },
        });
        if (claim.count === 1) {
          await this.prisma.postTarget.update({ where: { id: job.postTarget.id }, data: { status: "FAILED" } });
          await this.recomputePostStatus(job.postTarget.postId);
        }
        return { jobId: job.id, reconciled: true, providerStatus: "ERROR", status: "FAILED" };
      }
      if (st.state === "pending") {
        await this.prisma.publishJob.update({ where: { id: job.id }, data: { lastError: `Facebook is still processing (status ${st.videoStatus}).` } });
        return { jobId: job.id, reconciled: false, providerStatus: st.videoStatus.toUpperCase(), status: "NEEDS_RECONCILIATION" };
      }
      const scheduled = !!options.scheduledAt && options.scheduledAt * 1000 > Date.now();
      const won = await this.commitResult(job, {
        providerPostId: videoId,
        publishedAt: !scheduled && st.createdTime ? new Date(st.createdTime) : null,
        targetStatus: scheduled ? "SCHEDULED" : "PUBLISHED",
        metadata: { facebookVideoId: videoId, ...(st.permalink ? { permalink: st.permalink } : {}), reconciledAt: new Date().toISOString(), reconciledBy: actorId },
      });
      if (won) await this.recomputePostStatus(job.postTarget.postId);
      return { jobId: job.id, reconciled: true, providerStatus: "READY", status: "SUCCEEDED", ...(won ? {} : { alreadyRecovered: true }) };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Provider status check failed";
      await this.prisma.publishJob.update({ where: { id: job.id }, data: { lastError: message } });
      return { jobId: job.id, reconciled: false, providerStatus: "UNKNOWN", status: "NEEDS_RECONCILIATION" };
    }
  }

  /** Same race-safe transition as commitRecovery, for a provider-confirmed result. */
  private async commitResult(
    job: any,
    r: { providerPostId: string; publishedAt: Date | null; targetStatus: "PUBLISHED" | "SCHEDULED"; metadata: Record<string, unknown> },
  ): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx: any) => {
        const claim = await tx.publishJob.updateMany({
          where: { id: job.id, status: "NEEDS_RECONCILIATION" },
          data: { status: "SUCCEEDED", phase: "confirmed", lastError: null },
        });
        if (claim.count !== 1) return false;
        await tx.publishingResult.create({
          data: { publishJobId: job.id, providerPostId: r.providerPostId, publishedAt: r.publishedAt, responseMetadata: r.metadata },
        });
        await tx.postTarget.update({ where: { id: job.postTarget.id }, data: { status: r.targetStatus } });
        return true;
      });
    } catch (err) {
      if (isUniqueViolation(err)) return false;
      throw err;
    }
  }

  /**
   * Atomically transition one job NEEDS_RECONCILIATION → SUCCEEDED and write the
   * single PublishingResult. Returns true only for the winner. Safe under
   * concurrent rechecks: the conditional updateMany admits exactly one, and a
   * unique-constraint race on the result is caught and treated as "lost".
   * publishedAt stays null (unknown real time); reconciledAt records when WE
   * recovered it; providerPostId stays null (no fabricated media id).
   */
  private async commitRecovery(job: any, containerId: string, actorId: string): Promise<boolean> {
    const reconciledAt = new Date().toISOString();
    try {
      return await this.prisma.$transaction(async (tx: any) => {
        const claim = await tx.publishJob.updateMany({
          where: { id: job.id, status: "NEEDS_RECONCILIATION" },
          data: { status: "SUCCEEDED", phase: "recovered", lastError: null },
        });
        if (claim.count !== 1) return false; // another recheck won the transition
        await tx.publishingResult.create({
          data: {
            publishJobId: job.id,
            providerPostId: null, // real media id unknown — never invented
            publishedAt: null, // real publication time unknown — never fabricated
            responseMetadata: { recovered: true, recoveredContainerId: containerId, reconciledAt, reconciledBy: actorId },
          },
        });
        await tx.postTarget.update({ where: { id: job.postTarget.id }, data: { status: "PUBLISHED" } });
        return true;
      });
    } catch (err) {
      if (isUniqueViolation(err)) return false; // result already exists → lost the race
      throw err;
    }
  }

  /* ---------------- helpers ---------------- */

  private async listWhere(extra: Record<string, unknown>) {
    const jobs = await this.prisma.publishJob.findMany({
      where: { status: "NEEDS_RECONCILIATION", ...extra },
      orderBy: { createdAt: "desc" },
      take: 200,
      include: JOB_INCLUDE as never,
    });
    return jobs.map((j) => this.view(j));
  }

  private async loadWhere(where: Record<string, unknown>) {
    const job = await this.prisma.publishJob.findFirst({ where, include: JOB_INCLUDE as never });
    if (!job) throw new NotFoundException("Reconciliation job not found");
    return job;
  }

  /** Public-safe projection — deliberately omits tokens/ciphertext. */
  private view(j: any) {
    const profile = j.postTarget.socialProfile;
    const rmeta = (j.result?.responseMetadata ?? {}) as { recovered?: boolean; recoveredContainerId?: string; reconciledAt?: string };
    return {
      jobId: j.id,
      status: j.status,
      phase: j.phase,
      providerContainerId: j.providerContainerId,
      lastError: j.lastError,
      attempts: j.attempts,
      createdAt: j.createdAt,
      // Recovery is confirmed-published but with an UNKNOWN real publish time.
      recovered: j.phase === "recovered" || rmeta.recovered === true,
      publishedAt: j.result?.publishedAt ?? null, // null for a recovered publish
      reconciledAt: rmeta.reconciledAt ?? null,
      providerPostId: j.result?.providerPostId ?? null,
      workspaceId: j.postTarget.post.workspaceId,
      post: { id: j.postTarget.post.id, caption: j.postTarget.post.caption, status: j.postTarget.post.status },
      profile: { id: profile.id, name: profile.name, providerProfileId: profile.providerProfileId },
      provider: profile.socialAccount.provider,
    };
  }

  private async recomputePostStatus(postId: string): Promise<void> {
    const targets = await this.prisma.postTarget.findMany({ where: { postId } });
    const statuses = targets.map((t) => t.status as string);
    const anyPublished = statuses.includes("PUBLISHED");
    const anyFailed = statuses.includes("FAILED");
    const allTerminal = statuses.every((s) => ["PUBLISHED", "FAILED", "SCHEDULED", "CANCELED"].includes(s));
    let status: string;
    if (!allTerminal) status = "PROCESSING";
    else if (anyPublished && anyFailed) status = "PARTIALLY_PUBLISHED";
    else if (anyPublished) status = "PUBLISHED";
    else if (statuses.every((s) => s === "SCHEDULED")) status = "SCHEDULED";
    else status = "FAILED";
    await this.prisma.post.update({ where: { id: postId }, data: { status: status as never } });
  }
}

/** Prisma unique-constraint violation (P2002). */
function isUniqueViolation(err: unknown): boolean {
  return !!err && typeof err === "object" && (err as { code?: string }).code === "P2002";
}
