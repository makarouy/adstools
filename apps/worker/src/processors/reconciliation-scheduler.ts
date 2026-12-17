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

type ImportQueueLike = Pick<Queue<{ mediaAssetId: string }>, "add" | "getJob">;
const MAX_IMPORT_RECOVERIES = 3;

/**
 * Re-queue link imports that a worker restart (or lost Redis data) left in
 * PROCESSING with no queue entry. An import is idempotent until it succeeds
 * (it writes a READY row only after the upload), so running it again is safe.
 * After MAX_IMPORT_RECOVERIES attempts the import is marked FAILED with the
 * reason instead of looping.
 */
export async function recoverStuckImports(
  prisma: Pick<PrismaClient, "mediaAsset">,
  queue: ImportQueueLike,
  opts: { stuckMs: number; now?: Date; limit?: number },
): Promise<{ checked: number; requeued: number; failed: number; errors: number }> {
  const now = opts.now ?? new Date();
  const rows = await prisma.mediaAsset.findMany({
    where: { status: "PROCESSING", sourceUrl: { not: null }, updatedAt: { lt: new Date(now.getTime() - opts.stuckMs) } },
    select: { id: true, metadata: true, updatedAt: true },
    orderBy: { updatedAt: "asc" },
    take: opts.limit ?? 100,
  });
  let requeued = 0;
  let failed = 0;
  let errors = 0;
  for (const row of rows) {
    try {
      const meta = (row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata) ? row.metadata : {}) as Record<string, unknown>;
      const ids = [typeof meta.jobId === "string" ? meta.jobId : null, `import_${row.id}`].filter((x): x is string => !!x);
      const entries = await Promise.all(ids.map((id) => queue.getJob(id)));
      const states = await Promise.all(entries.filter((e) => e).map((e) => e!.getState()));
      if (states.some((st) => LIVE_STATES.has(st))) continue;

      const recoveries = Number(meta.recoveries ?? 0);
      if (recoveries >= MAX_IMPORT_RECOVERIES) {
        const r = await prisma.mediaAsset.updateMany({
          where: { id: row.id, status: "PROCESSING", updatedAt: row.updatedAt },
          data: { status: "FAILED", importError: "The import stopped several times without finishing. Retry it, or upload the file." },
        });
        failed += r.count;
        continue;
      }
      const jobId = `import_${row.id.slice(0, 8)}_${now.getTime().toString(36)}`;
      const r = await prisma.mediaAsset.updateMany({
        where: { id: row.id, status: "PROCESSING", updatedAt: row.updatedAt },
        data: { metadata: { ...meta, jobId, recoveries: recoveries + 1, stage: "queued", progress: null } },
      });
      if (!r.count) continue;
      await queue.add("import", { mediaAssetId: row.id }, {
        jobId, attempts: 3, backoff: { type: "exponential", delay: 15_000 }, removeOnComplete: 500, removeOnFail: 2000,
      });
      requeued++;
    } catch {
      errors++;
    }
  }
  return { checked: rows.length, requeued, failed, errors };
}
