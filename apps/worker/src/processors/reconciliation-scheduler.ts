import type { Queue } from "bullmq";
import type { PrismaClient } from "@socialflow/database";

type PublishJobData = { publishJobId: string };

/** Providers whose processor branch resumes from a persisted phase with a status check only. */
export const RECONCILABLE_PROVIDERS = ["FACEBOOK", "INSTAGRAM", "YOUTUBE", "TIKTOK"] as const;

/**
 * Re-enqueue ambiguous publish jobs for a safe status check.
 * The publishing processor is phase-aware: it checks provider state and never
 * repeats an ambiguous publish request. A stable queue job id deduplicates
 * concurrent scheduler passes across multiple worker replicas.
 */
export async function enqueueReconciliationPass(
  prisma: Pick<PrismaClient, "publishJob">,
  queue: Queue<PublishJobData>,
): Promise<{ found: number; enqueued: number; failed: number }> {
  const jobs = await prisma.publishJob.findMany({
    where: {
      status: "NEEDS_RECONCILIATION",
      postTarget: {
        socialProfile: {
          socialAccount: { provider: { in: [...RECONCILABLE_PROVIDERS] } },
        },
      },
    },
    select: { id: true },
  });

  // Keep one stable queue id per publish job. BullMQ deduplicates while queued
  // or active; auto-removal allows the next polling pass to recheck unresolved jobs.
  let enqueued = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      await queue.add(
        "publish",
        { publishJobId: job.id },
        {
          jobId: `reconcile_${job.id}`,
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
      enqueued++;
    } catch {
      // A queue outage must not terminate the worker's periodic scheduler.
      failed++;
    }
  }
  return { found: jobs.length, enqueued, failed };
}

/** Phases meaning a publish request may already have reached the provider. */
const STARTED_PHASES = new Set([
  "publish_started", "ambiguous", "fb_upload_started", "fb_processing",
  "fb_post_started", "yt_upload_started", "tt_publish_started",
]);
const LIVE_STATES = new Set(["active", "waiting", "delayed", "prioritized", "waiting-children"]);

type QueueLike = Pick<Queue<PublishJobData>, "add" | "getJob">;

/**
 * Recover publish jobs that no worker will ever pick up again:
 *  - PROCESSING rows whose worker died (crash, OOM, deploy) and that BullMQ
 *    gave up on as stalled;
 *  - QUEUED rows whose queue entry is gone (API stopped between saving the job
 *    and enqueueing it, or Redis lost data).
 * A job counts as stuck only when its row hasn't changed for `stuckMs` and no
 * BullMQ entry for it is waiting, delayed or running. A job whose publish may
 * have started is parked for reconciliation (status check only — never sent
 * again); anything else is safely re-enqueued.
 */
export async function recoverStuckJobs(
  prisma: Pick<PrismaClient, "publishJob">,
  queue: QueueLike,
  opts: { stuckMs: number; now?: Date; limit?: number },
): Promise<{ checked: number; parked: number; requeued: number; failed: number }> {
  const now = opts.now ?? new Date();
  const cutoff = new Date(now.getTime() - opts.stuckMs);
  const rows = await prisma.publishJob.findMany({
    where: { status: { in: ["PROCESSING", "QUEUED"] }, updatedAt: { lt: cutoff } },
    select: { id: true, status: true, phase: true, idempotencyKey: true, scheduledAt: true, updatedAt: true },
    orderBy: { updatedAt: "asc" },
    take: opts.limit ?? 200,
  });

  let parked = 0;
  let requeued = 0;
  let failed = 0;
  for (const row of rows) {
    try {
      const entries = await Promise.all(
        [row.idempotencyKey, `reconcile_${row.id}`, `recover_${row.id}`].map((id) => queue.getJob(id)),
      );
      const states = await Promise.all(entries.filter((e) => e).map((e) => e!.getState()));
      if (states.some((st) => LIVE_STATES.has(st))) continue; // a worker will get to it

      if (row.status === "PROCESSING" && STARTED_PHASES.has(row.phase ?? "")) {
        // Conditional on the row being unchanged, so a worker that just woke up wins.
        const r = await prisma.publishJob.updateMany({
          where: { id: row.id, status: "PROCESSING", updatedAt: row.updatedAt },
          data: {
            status: "NEEDS_RECONCILIATION",
            lastError: "The worker stopped while publishing. Checking the provider instead of publishing again.",
          },
        });
        parked += r.count;
        continue;
      }
      const r = await prisma.publishJob.updateMany({
        where: { id: row.id, status: row.status, updatedAt: row.updatedAt },
        data: { status: "QUEUED" },
      });
      if (!r.count) continue;
      const delay = row.scheduledAt ? Math.max(0, row.scheduledAt.getTime() - now.getTime()) : 0;
      await queue.add(
        "publish",
        { publishJobId: row.id },
        {
          jobId: `recover_${row.id}`,
          delay: delay || undefined,
          attempts: 3,
          backoff: { type: "exponential", delay: 10_000 },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
      requeued++;
    } catch {
      failed++; // Redis or DB hiccup: try again next pass
    }
  }
  return { checked: rows.length, parked, requeued, failed };
}
