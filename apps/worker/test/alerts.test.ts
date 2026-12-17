import { test } from "node:test";
import assert from "node:assert/strict";
import { collectAlertFindings, sendAlerts } from "../src/processors/alerts";

function throttle() {
  const keys = new Set<string>();
  return { keys, set: async (k: string) => (keys.has(k) ? null : (keys.add(k), "OK")) };
}

test("findings count parked-over-an-hour and recent failures by updatedAt", async () => {
  const seen: any[] = [];
  const prisma: any = { publishJob: { count: async (a: any) => { seen.push(a.where); return a.where.status === "FAILED" ? 3 : 1; } } };
  const now = new Date("2026-12-17T12:00:00Z");
  const f = await collectAlertFindings(prisma, now, null);
  assert.deepEqual(f, { parkedOverHour: 1, failedLastHour: 3, recovered: null });
  assert.equal(seen[0].updatedAt.lt.toISOString(), "2026-12-17T11:00:00.000Z");
});

test("each alert kind is sent at most once per throttle window", async () => {
  const t = throttle();
  const sent: string[] = [];
  const send = async (_u: string, m: string) => { sent.push(m); return { ok: true }; };
  const f = { parkedOverHour: 2, failedLastHour: 0, recovered: { parked: 1, requeued: 0 } };
  assert.deepEqual(await sendAlerts("https://hook", f, t as any, send), ["parked", "recovered"]);
  assert.deepEqual(await sendAlerts("https://hook", f, t as any, send), []);
  assert.equal(sent.length, 2);
  assert.match(sent[0], /Reconciliation/);
});

test("nothing to report sends nothing", async () => {
  const sent: string[] = [];
  await sendAlerts("https://hook", { parkedOverHour: 0, failedLastHour: 0, recovered: { parked: 0, requeued: 0 } }, throttle() as any, async (_u, m) => { sent.push(m); return { ok: true }; });
  assert.equal(sent.length, 0);
});
