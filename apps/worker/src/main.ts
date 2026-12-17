import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import { PrismaClient } from "@socialflow/database";
import { processPublishJob } from "./processors/publishing.processor";
import { runAutoReplyPass } from "./processors/auto-reply.processor";
import { processAdCreation } from "./processors/ads.processor";
import { processImportJob } from "./processors/import.processor";
import { runAnalyticsRefreshPass } from "./processors/analytics-refresh";
import { enqueueReconciliationPass, recoverStuckImports, recoverStuckJobs } from "./processors/reconciliation-scheduler";
import { collectAlertFindings, sendAlerts } from "./processors/alerts";
import { setting } from "./settings";

interface PublishJobData {
  publishJobId: string;
}

const AUTO_REPLY_INTERVAL_MS = Number(process.env.AUTO_REPLY_INTERVAL_MS ?? 30_000);
// Analytics auto-refresh: off unless ANALYTICS_REFRESH_INTERVAL_MIN > 0.
const ANALYTICS_REFRESH_INTERVAL_MS = Number(process.env.ANALYTICS_REFRESH_INTERVAL_MIN ?? 0) * 60_000;

const connection = new IORedis(process.env.REDIS_URL ?? "redis://localhost:6379", {
  maxRetriesPerRequest: null,
});
const prisma = new PrismaClient();

export const publishingQueue = new Queue<PublishJobData>("publishing", { connection });
const importQueue = new Queue<{ mediaAssetId: string }>("media-import", { connection });

interface ImportJobData { mediaAssetId: string; }
const importWorker = new Worker<ImportJobData>(
  "media-import",
  async (job) =>
    processImportJob(prisma, job.data.mediaAssetId, undefined, {
      attemptsMade: job.attemptsMade,
      maxAttempts: Math.max(1, job.opts.attempts ?? 1),
    }),
  { connection, concurrency: Math.min(20, Math.max(1, Number(process.env.IMPORT_CONCURRENCY ?? 3) || 3)) },
);
importWorker.on("failed", (job, error) => console.error("Import job failed", job?.id, error.message));

// Carousel ads (Meta Marketing API), always created PAUSED. Steps are checkpointed,
// so a retry resumes; the lock covers Meta's video processing wait.
const adsWorker = new Worker<{ adCreationId: string }>(
  "ads",
  async (job) =>
    processAdCreation(prisma, job.data.adCreationId, undefined, {
      attemptsMade: job.attemptsMade,
      maxAttempts: Math.max(1, job.opts.attempts ?? 1),
    }),
  { connection, concurrency: 2, lockDuration: 10 * 60_000, stalledInterval: 5 * 60_000, maxStalledCount: 1 },
);
adsWorker.on("failed", (job, error) => console.error("Ad creation job failed", job?.id, error.message));

const worker = new Worker<PublishJobData>(
  "publishing",
  async (job) => {
    return processPublishJob(prisma, job.data.publishJobId);
  },
  {
    connection,
    concurrency: Number(process.env.PUBLISH_CONCURRENCY ?? 5),
    // Instagram video containers can take minutes to process; keep the lock long
    // and let BullMQ renew it so a slow-but-alive job is not treated as stalled
    // and re-run (which could double-publish).
    lockDuration: Number(process.env.PUBLISH_LOCK_MS ?? 120_000),
    stalledInterval: Number(process.env.PUBLISH_STALLED_MS ?? 120_000),
    maxStalledCount: 1,
  },
);

worker.on("completed", (job) => console.info("Publish job done", job.id));
worker.on("failed", (job, error) =>
  console.error("Publish job failed", job?.id, error.message),
);

// Recheck ambiguous Facebook/Instagram publishes automatically. The publishing
// processor resumes from its persisted phase and only asks the provider for
// status; it never blindly sends a second publish request.
const RECONCILIATION_INTERVAL_MS = Math.max(
  15_000,
  Number(process.env.PUBLISH_RECONCILIATION_INTERVAL_MS ?? 60_000),
);
let reconciliationRunning = false;
async function runReconciliationScheduler(): Promise<void> {
  if (reconciliationRunning) return;
  reconciliationRunning = true;
  try {
    const result = await enqueueReconciliationPass(prisma, publishingQueue);
    if (result.enqueued || result.failed) {
      console.info("Publish reconciliation scheduled", result);
    }
  } catch (err) {
    console.error("Publish reconciliation scheduler failed", err);
  } finally {
    reconciliationRunning = false;
  }
}
void runReconciliationScheduler();

// Heartbeat for GET /v1/health/ready (key name: WORKER_HEARTBEAT_KEY in the API).
const HEARTBEAT_KEY = "adstools:worker:heartbeat";
const beat = () => connection.set(HEARTBEAT_KEY, new Date().toISOString(), "EX", 90).catch(() => undefined);
void beat();
const heartbeatTimer = setInterval(() => void beat(), 30_000);

// Recover jobs nothing will pick up again (worker died mid-job, or the queue
// entry was lost). Started publishes are parked for a status check; others are
// re-enqueued. See recoverStuckJobs.
const STUCK_JOB_MS = Math.max(5 * 60_000, Number(process.env.PUBLISH_STUCK_MS ?? 30 * 60_000));
let stuckSweepRunning = false;
async function runStuckJobSweep(): Promise<void> {
  if (stuckSweepRunning) return;
  stuckSweepRunning = true;
  try {
    const r = await recoverStuckJobs(prisma, publishingQueue, { stuckMs: STUCK_JOB_MS });
    if (r.parked || r.requeued || r.failed) console.warn("Recovered stuck publish jobs", r);
    // Imports: a download updates its row at least every few seconds, so 15 minutes unchanged means stranded.
    const ri = await recoverStuckImports(prisma, importQueue, { stuckMs: Number(process.env.IMPORT_STUCK_MS ?? 15 * 60_000) });
    if (ri.requeued || ri.failed || ri.errors) console.warn("Recovered stuck imports", ri);
    // Alerts ride on the same 5-minute pass.
    const webhook = await setting(prisma, "ALERT_WEBHOOK_URL");
    if (webhook) {
      const findings = await collectAlertFindings(prisma, new Date(), { parked: r.parked, requeued: r.requeued });
      const sent = await sendAlerts(webhook, findings, connection);
      if (sent.length) console.info("Alerts sent", sent);
    }
  } catch (err) {
    console.error("Stuck publish job sweep failed", err);
  } finally {
    stuckSweepRunning = false;
  }
}
const stuckSweepTimer = setInterval(() => void runStuckJobSweep(), Math.max(60_000, Number(process.env.PUBLISH_STUCK_SWEEP_MS ?? 5 * 60_000)));
const reconciliationTimer = setInterval(
  () => void runReconciliationScheduler(),
  RECONCILIATION_INTERVAL_MS,
);

// Auto-reply poller: scans enabled rules on a fixed interval. A simple timer is
// enough; it is idempotent (HandledComment dedupes) so overlapping runs are safe.
let autoReplyRunning = false;
const autoReplyTimer = setInterval(async () => {
  if (autoReplyRunning) return;
  autoReplyRunning = true;
  try {
    await runAutoReplyPass(prisma);
  } catch (err) {
    console.error("Auto-reply pass failed", err);
  } finally {
    autoReplyRunning = false;
  }
}, AUTO_REPLY_INTERVAL_MS);

// Analytics refresher: optional periodic pass over workspaces with the
// entitlement. Disabled unless ANALYTICS_REFRESH_INTERVAL_MIN is set.
let analyticsRunning = false;
const analyticsTimer =
  ANALYTICS_REFRESH_INTERVAL_MS > 0
    ? setInterval(async () => {
        if (analyticsRunning) return;
        analyticsRunning = true;
        try {
          const r = await runAnalyticsRefreshPass(prisma);
          if (r.refreshed) console.info("Analytics refreshed", r.refreshed);
        } catch (err) {
          console.error("Analytics refresh pass failed", err);
        } finally {
          analyticsRunning = false;
        }
      }, ANALYTICS_REFRESH_INTERVAL_MS)
    : null;

async function shutdown(): Promise<void> {
  clearInterval(autoReplyTimer);
  if (analyticsTimer) clearInterval(analyticsTimer);
  clearInterval(reconciliationTimer);
  clearInterval(stuckSweepTimer);
  clearInterval(heartbeatTimer);
  await connection.del(HEARTBEAT_KEY).catch(() => undefined);
  await worker.close();
  await importWorker.close();
  await importQueue.close();
  await adsWorker.close();
  await prisma.$disconnect();
  await connection.quit();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

console.info("adstools worker started");
