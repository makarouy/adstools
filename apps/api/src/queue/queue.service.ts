import {
  Injectable,
  OnModuleDestroy,
} from "@nestjs/common";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { loadConfig } from "../config/configuration";
import { PUBLISHING_QUEUE, MEDIA_IMPORT_QUEUE, ADS_QUEUE, WORKER_HEARTBEAT_KEY, type PublishJobData, type ImportJobData } from "./queue.constants";

@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly connection = new IORedis(loadConfig().redisUrl, {
    maxRetriesPerRequest: null,
  });
  private readonly publishing = new Queue<PublishJobData>(PUBLISHING_QUEUE, {
    connection: this.connection,
  });
  private readonly imports = new Queue<ImportJobData>(MEDIA_IMPORT_QUEUE, {
    connection: this.connection,
  });
  private readonly ads = new Queue<{ adCreationId: string }>(ADS_QUEUE, {
    connection: this.connection,
  });

  /** Create a carousel ad in the worker (checkpointed steps; retries resume). */
  async enqueueAdCreation(adCreationId: string): Promise<void> {
    await this.ads.add("carousel", { adCreationId }, {
      jobId: `ad_${adCreationId}`,
      attempts: 4,
      backoff: { type: "exponential", delay: 30_000 },
      removeOnComplete: 500,
      removeOnFail: 1000,
    });
  }

  /** Enqueue a publish job. delayMs schedules it; idempotencyKey dedupes retries. */
  async enqueuePublish(
    data: PublishJobData,
    opts: { delayMs?: number; idempotencyKey: string },
  ): Promise<void> {
    await this.publishing.add("publish", data, {
      jobId: opts.idempotencyKey,
      delay: opts.delayMs && opts.delayMs > 0 ? opts.delayMs : undefined,
      attempts: 5,
      backoff: { type: "exponential", delay: 10_000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }

  /** Move a delayed publish job to a new delay (reschedule). Removes the
   * existing job by its stable jobId and re-adds it, so the calendar can shift
   * a not-yet-run job. A delay of 0 enqueues it to run immediately. */
  async reschedulePublish(
    data: PublishJobData,
    opts: { delayMs?: number; idempotencyKey: string },
  ): Promise<void> {
    await this.publishing.remove(opts.idempotencyKey).catch(() => {
      /* already gone — re-add below */
    });
    await this.enqueuePublish(data, opts);
  }

  /**
   * Ask the worker to re-check a parked job. The processor resumes from the
   * job's stored phase and only asks the provider for status — it never sends
   * the post again. A stable id dedupes repeated clicks and the worker's own
   * periodic pass.
   */
  async enqueueReconcile(publishJobId: string): Promise<void> {
    await this.publishing.add("publish", { publishJobId }, {
      jobId: `reconcile_${publishJobId}`,
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: true,
    });
  }

  /** Remove a queued import that hasn't started (cancel). Running jobs stop cooperatively in the worker. */
  async removeImportIfWaiting(jobId: string): Promise<boolean> {
    const job = await this.imports.getJob(jobId);
    if (!job) return false;
    const state = await job.getState();
    if (state === "waiting" || state === "delayed" || state === "prioritized") {
      await job.remove();
      return true;
    }
    return false;
  }

  /** Redis round trip (readiness). */
  async ping(): Promise<boolean> {
    return (await this.connection.ping()) === "PONG";
  }

  /** Last heartbeat the worker wrote (ISO time), or null if none is current. */
  async workerHeartbeat(): Promise<string | null> {
    return this.connection.get(WORKER_HEARTBEAT_KEY);
  }

  /** Counts per BullMQ state for the publishing queue (backlog monitoring). */
  async publishingCounts(): Promise<Record<string, number>> {
    return this.publishing.getJobCounts("waiting", "active", "delayed", "failed");
  }

  /** Remove a delayed/queued publish job (cancel). No-op if already gone. */
  async cancelPublish(idempotencyKey: string): Promise<void> {
    await this.publishing.remove(idempotencyKey).catch(() => {
      /* already removed, running, or completed */
    });
  }

  /** Queue an import. `jobId` differs per retry so a finished earlier job can't swallow it. */
  async enqueueImport(data: ImportJobData, jobId = `import_${data.mediaAssetId}`): Promise<void> {
    await this.imports.add("import", data, {
      jobId,
      attempts: 3,
      backoff: { type: "exponential", delay: 15_000 },
      removeOnComplete: 500,
      removeOnFail: 2000,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.publishing.close();
    await this.imports.close();
    await this.ads.close();
    await this.connection.quit();
  }
}
