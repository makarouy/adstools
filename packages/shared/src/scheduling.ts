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
