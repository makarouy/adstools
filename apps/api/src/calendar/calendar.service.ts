import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { needsWorkerDelay } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { QueueService } from "../queue/queue.service";

const MIN_SCHEDULE_AHEAD_S = 10 * 60;
const MAX_SCHEDULE_AHEAD_S: Record<string, number> = {
  video: 180 * 86400, reel: 30 * 86400, photos: 30 * 86400,
  text: 30 * 86400, carousel: 30 * 86400, story: 0,
};
// Job states that mean the provider was already contacted — not reschedulable
// or cancellable from the calendar (we never touch a live/ambiguous publish).
const DISPATCHED = new Set(["SUCCEEDED", "PROCESSING", "NEEDS_RECONCILIATION"]);

type ProviderOptions = { kind?: string; scheduledAt?: number | null };

/**
 * Content calendar over the existing posts/jobs. Read side returns dated items
 * for month/week/day rendering; write side reschedules or cancels a post that
 * has NOT yet been dispatched to a provider (so no duplicate or orphaned
 * provider-side post is ever created).
 */
@Injectable()
export class CalendarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly queue: QueueService,
  ) {}

  /** Items whose effective date falls within [from, to] (unix seconds). */
  async getCalendar(workspaceId: string, userId: string, from?: number, to?: number) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const now = Math.floor(Date.now() / 1000);
    const fromS = from ?? now - 30 * 86400;
    const toS = to ?? now + 60 * 86400;
    if (toS < fromS) throw new BadRequestException("`to` must be after `from`");

    const posts = await this.prisma.post.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: 500,
      include: {
        targets: {
          include: {
            socialProfile: { include: { socialAccount: true } },
            job: { include: { result: true } },
          },
        },
      },
    });

    const items = posts
      .map((p) => this.toItem(p))
      .filter((it) => it.scheduledFor >= fromS && it.scheduledFor <= toS)
      .sort((a, b) => a.scheduledFor - b.scheduledFor);

    return { from: fromS, to: toS, items };
  }

  async reschedule(workspaceId: string, userId: string, postId: string, scheduledAt: number) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const post = await this.load(workspaceId, postId);

    const kind = this.kindOf(post);
    this.assertScheduleWindow(kind, scheduledAt);
    this.assertNotDispatched(post, "reschedule");

    const when = new Date(scheduledAt * 1000);
    await this.prisma.$transaction(async (tx: any) => {
      await tx.post.update({ where: { id: post.id }, data: { status: "SCHEDULED" } });
      for (const t of post.targets) {
        const provider = t.socialProfile.socialAccount.provider;
        const opts = { ...((t.providerOptions ?? {}) as ProviderOptions), scheduledAt };
        await tx.postTarget.update({
          where: { id: t.id },
          data: { status: "SCHEDULED", providerOptions: opts },
        });
        if (t.job) {
          await tx.publishJob.update({
            where: { id: t.job.id },
            data: {
              status: "QUEUED",
              scheduledAt: needsWorkerDelay(provider, scheduledAt) ? when : null,
            },
          });
        }
      }
    });

    // Re-enqueue outside the transaction. FB = immediate (native scheduling);
    // IG = delayed until the time.
    for (const t of post.targets) {
      if (!t.job) continue;
      const provider = t.socialProfile.socialAccount.provider;
      const delayMs = needsWorkerDelay(provider, scheduledAt) ? Math.max(0, when.getTime() - Date.now()) : 0;
      await this.queue.reschedulePublish({ publishJobId: t.job.id }, { delayMs, idempotencyKey: t.job.idempotencyKey });
    }

    return { id: post.id, status: "SCHEDULED", scheduledAt };
  }

  async cancel(workspaceId: string, userId: string, postId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "EDITOR");
    const post = await this.load(workspaceId, postId);
    this.assertNotDispatched(post, "cancel");

    await this.prisma.$transaction(async (tx: any) => {
      await tx.post.update({ where: { id: post.id }, data: { status: "CANCELED" } });
      for (const t of post.targets) {
        await tx.postTarget.update({ where: { id: t.id }, data: { status: "CANCELED" } });
        if (t.job) await tx.publishJob.update({ where: { id: t.job.id }, data: { status: "CANCELED" } });
      }
    });
    for (const t of post.targets) {
      if (t.job) await this.queue.cancelPublish(t.job.idempotencyKey);
    }
    return { id: post.id, status: "CANCELED" };
  }

  /* ---------- helpers ---------- */

  private async load(workspaceId: string, postId: string) {
    const post = await this.prisma.post.findFirst({
      where: { id: postId, workspaceId },
      include: {
        targets: {
          include: {
            socialProfile: { include: { socialAccount: true } },
            job: true,
          },
        },
      },
    });
    if (!post) throw new NotFoundException("Post not found");
    return post;
  }

  private kindOf(post: any): string {
    const opts = (post.targets[0]?.providerOptions ?? {}) as ProviderOptions;
    return opts.kind ?? "text";
  }

  private assertScheduleWindow(kind: string, scheduledAt: number): void {
    const now = Math.floor(Date.now() / 1000);
    const max = MAX_SCHEDULE_AHEAD_S[kind] ?? 30 * 86400;
    if (max === 0) throw new BadRequestException(`${kind} posts cannot be scheduled`);
    if (scheduledAt < now + MIN_SCHEDULE_AHEAD_S) {
      throw new BadRequestException("scheduledAt must be at least 10 minutes ahead");
    }
    if (scheduledAt > now + max) {
      throw new BadRequestException("scheduledAt is too far ahead for this post type");
    }
  }

  private assertNotDispatched(post: any, action: string): void {
    for (const t of post.targets) {
      const js = t.job?.status as string | undefined;
      if (js && DISPATCHED.has(js)) {
        throw new BadRequestException(
          `Cannot ${action}: this post has already been sent to a provider (job ${js}).`,
        );
      }
    }
    if (["PUBLISHED", "PARTIALLY_PUBLISHED", "CANCELED"].includes(post.status)) {
      throw new BadRequestException(`Cannot ${action} a ${post.status.toLowerCase()} post.`);
    }
  }

  private toItem(post: any) {
    const opts = (post.targets[0]?.providerOptions ?? {}) as ProviderOptions;
    // Effective date: the scheduled time if set, else when it was created.
    const createdS = Math.floor(new Date(post.createdAt).getTime() / 1000);
    const scheduledFor = opts.scheduledAt ?? createdS;
    return {
      postId: post.id,
      caption: typeof post.caption === "string" ? post.caption.slice(0, 120) : null,
      kind: opts.kind ?? "text",
      status: post.status,
      scheduledFor,
      scheduled: opts.scheduledAt != null,
      targets: post.targets.map((t: any) => ({
        provider: t.socialProfile.socialAccount.provider,
        profile: t.socialProfile.name,
        status: t.status,
        jobStatus: t.job?.status ?? null,
      })),
    };
  }
}
