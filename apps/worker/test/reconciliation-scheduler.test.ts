import { test } from "node:test";
import assert from "node:assert/strict";
import { enqueueReconciliationPass } from "../src/processors/reconciliation-scheduler";

test("reconciliation scheduler queues ambiguous Facebook and Instagram jobs with stable deduplication ids", async () => {
  const calls: Array<{ name: string; data: { publishJobId: string }; options: { jobId: string } }> = [];
  const prisma = {
    publishJob: {
      findMany: async (args: any) => {
        assert.equal(args.where.status, "NEEDS_RECONCILIATION");
        assert.deepEqual(args.where.postTarget.socialProfile.socialAccount.provider.in, ["FACEBOOK", "INSTAGRAM"]);
        return [{ id: "fb-job" }, { id: "ig-job" }];
      },
    },
  };
  const queue = {
    add: async (name: string, data: any, options: any) => {
      calls.push({ name, data, options });
      return {} as any;
    },
  };

  const result = await enqueueReconciliationPass(prisma as any, queue as any);
  assert.deepEqual(result, { found: 2, enqueued: 2, failed: 0 });
  assert.deepEqual(calls.map((c) => c.options.jobId), ["reconcile_fb-job", "reconcile_ig-job"]);
  assert.ok(calls.every((c) => c.name === "publish" && c.c.options.attempts === 1 && c.options.removeOnComplete === true && c.options.removeOnFail === true));
});

test("reconciliation scheduler counts queue failures and continues with remaining jobs", async () => {
  let calls = 0;
  const prisma = {
    publishJob: { findMany: async () => [{ id: "bad-job" }, { id: "good-job" }] },
  };
  const queue = {
    add: async (_name: string, data: any) => {
      calls++;
      if (data.publishJobId === "bad-job") throw new Error("Redis unavailable");
      return {} as any;
    },
  };

  const result = await enqueueReconciliationPass(prisma as any, queue as any);
  assert.deepEqual(result, { found: 2, enqueued: 1, failed: 1 });
  assert.equal(calls, 2);
});
