import { test } from "node:test";
import assert from "node:assert/strict";
import { successTargetStatus, needsWorkerDelay, providerSchedulesNatively } from "../src/scheduling";

test("facebook scheduled stays SCHEDULED; published when immediate", () => {
  assert.equal(successTargetStatus("FACEBOOK", 1800000000), "SCHEDULED");
  assert.equal(successTargetStatus("FACEBOOK", null), "PUBLISHED");
});
test("instagram scheduled becomes PUBLISHED on success (no native scheduling)", () => {
  assert.equal(successTargetStatus("INSTAGRAM", 1800000000), "PUBLISHED");
  assert.equal(successTargetStatus("INSTAGRAM", null), "PUBLISHED");
});
test("worker delay only for non-facebook scheduled jobs", () => {
  assert.equal(needsWorkerDelay("FACEBOOK", 1800000000), false);
  assert.equal(needsWorkerDelay("INSTAGRAM", 1800000000), true);
  assert.equal(needsWorkerDelay("INSTAGRAM", null), false);
  assert.equal(providerSchedulesNatively("FACEBOOK"), true);
});

test("YouTube schedules natively (status.publishAt): no worker delay, scheduled stays SCHEDULED", () => {
  assert.equal(providerSchedulesNatively("YOUTUBE"), true);
  assert.equal(needsWorkerDelay("YOUTUBE", 1800000000), false);
  assert.equal(successTargetStatus("YOUTUBE", 1800000000), "SCHEDULED");
  assert.equal(successTargetStatus("YOUTUBE", null), "PUBLISHED");
});

/*
 * The scheduling CONTRACT that both createPost() and publishDraft() now share:
 * a job's BullMQ delay comes from needsWorkerDelay(), and the eventual target
 * status from successTargetStatus(). Encoding the full 4-case table here guards
 * both API paths against drifting apart again.
 */
function jobPlan(provider: string, scheduledAt: number | null) {
  return {
    bullDelayed: needsWorkerDelay(provider, scheduledAt), // true ⇒ job held until time
    enqueuedImmediately: !needsWorkerDelay(provider, scheduledAt),
    finalStatus: successTargetStatus(provider, scheduledAt),
  };
}
const T = 1800000000;

test("immediate Facebook: enqueue now, publish now → PUBLISHED", () => {
  assert.deepEqual(jobPlan("FACEBOOK", null), { bullDelayed: false, enqueuedImmediately: true, finalStatus: "PUBLISHED" });
});
test("scheduled Facebook: enqueue now (FB holds natively) → SCHEDULED", () => {
  assert.deepEqual(jobPlan("FACEBOOK", T), { bullDelayed: false, enqueuedImmediately: true, finalStatus: "SCHEDULED" });
});
test("immediate Instagram: enqueue now, publish now → PUBLISHED", () => {
  assert.deepEqual(jobPlan("INSTAGRAM", null), { bullDelayed: false, enqueuedImmediately: true, finalStatus: "PUBLISHED" });
});
test("scheduled Instagram: worker-delayed to time, publishes then → PUBLISHED", () => {
  assert.deepEqual(jobPlan("INSTAGRAM", T), { bullDelayed: true, enqueuedImmediately: false, finalStatus: "PUBLISHED" });
});
