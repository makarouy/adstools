/**
 * Where scheduling happens per provider.
 *
 * - Facebook (scheduled_publish_time) and YouTube (status.publishAt) support
 *   native scheduling: the job is enqueued immediately and the platform holds
 *   the post, so a scheduled target stays SCHEDULED until it goes live.
 * - Every other provider (Instagram, …) has no native scheduling: the job is
 *   delayed until the scheduled time, and when it runs it publishes NOW — so on
 *   success the target is PUBLISHED, never left SCHEDULED.
 */
export function providerSchedulesNatively(provider: string): boolean {
  return provider === "FACEBOOK" || provider === "YOUTUBE";
}

/** True if a scheduled post for this provider must be delayed by the worker. */
export function needsWorkerDelay(provider: string, scheduledAt?: number | null): boolean {
  return !!scheduledAt && !providerSchedulesNatively(provider);
}

/** Target status after a confirmed successful publish. */
export function successTargetStatus(
  provider: string,
  scheduledAt?: number | null,
): "SCHEDULED" | "PUBLISHED" {
  return providerSchedulesNatively(provider) && scheduledAt ? "SCHEDULED" : "PUBLISHED";
}

/** Job phases meaning a publish request may already have reached the provider. */
export const PUBLISH_STARTED_PHASES: ReadonlySet<string> = new Set([
  "publish_started", "ambiguous", "fb_upload_started", "fb_processing",
  "fb_post_started", "yt_upload_started", "tt_publish_started",
]);

/**
 * May a failed Page target be sent again without risking a duplicate post?
 * Only when the job failed cleanly: no provider result, and no phase showing a
 * publish request may already have reached the provider.
 */
export function canRetryTarget(t: { targetStatus: string; jobStatus: string | null; phase: string | null; providerPostId: string | null }): boolean {
  return t.targetStatus === "FAILED" && t.jobStatus === "FAILED" && !t.providerPostId && !(t.phase && PUBLISH_STARTED_PHASES.has(t.phase));
}
