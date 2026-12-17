import type { Queue } from "bullmq";
import type { PrismaClient } from "@socialflow/database";

type PublishJobData = { publishJobId: string };

/**
 * Re-enqueue ambiguous Facebook/Instagram publish jobs for a safe status check.
 * The publishing processor is phase-aware: it checks provider state and never
 * repeats an ambiguous publish request. A minute-bucket job id deduplicates
 * concurrent scheduler passes across multiple worker replicas.
 */
export async function enqueueReconciliationPass(
  prisma: Pick<PrismaClient, "publishJob">,
  queue: Queue<PublishJobData>,
  now = Date.now(),
  intervalMs = 60_000,
): Promise<{ found: number; enqueued: number; failed: number }> {
  const jobs = await prisma.publishJob.findMany({
    where: {
      status: "NEEDS_RECONCILIATION",
      postTarget: {
        socialProfile: {
          socialAccount: { provider: { in: ["FACEBOOK", "INSTAGRAM"] } },
        },
      },
    },
    select: { id: true },
  });

  // Keep one stable queue id per publish job. BullMQ deduplicates while queued
  // or active; auto-removal allows the next polling pass to recheck unresolved jobs.
  void now;
  void intervalMs;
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
