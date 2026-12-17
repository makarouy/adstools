import type { PrismaClient } from "@socialflow/database";
import { sendAlert } from "@socialflow/shared";

/** Minimal Redis surface: SET key value NX EX seconds. */
type Throttle = { set(key: string, value: string, ex: "EX", seconds: number, nx: "NX"): Promise<unknown> };

export interface AlertFindings {
  parkedOverHour: number;
  failedLastHour: number;
  recovered: { parked: number; requeued: number } | null;
}

/** What needs an operator's attention right now (counts only, no tenant content). */
export async function collectAlertFindings(
  prisma: Pick<PrismaClient, "publishJob">,
  now: Date,
  recovered: AlertFindings["recovered"],
): Promise<AlertFindings> {
  const hourAgo = new Date(now.getTime() - 3600_000);
  const [parkedOverHour, failedLastHour] = await Promise.all([
    prisma.publishJob.count({ where: { status: "NEEDS_RECONCILIATION", updatedAt: { lt: hourAgo } } }),
    prisma.publishJob.count({ where: { status: "FAILED", updatedAt: { gte: hourAgo } } }),
  ]);
  return { parkedOverHour, failedLastHour, recovered };
}

/** One message per finding kind, each at most once per hour (Redis NX key), so a stuck problem doesn't spam. */
export async function sendAlerts(
  webhookUrl: string,
  findings: AlertFindings,
  throttle: Throttle,
  send: typeof sendAlert = sendAlert,
): Promise<string[]> {
  const messages: [string, string][] = [];
  if (findings.parkedOverHour > 0) {
    messages.push(["parked", `${findings.parkedOverHour} publish job(s) have waited over an hour for a provider status check. See Admin → Reconciliation.`]);
  }
  if (findings.failedLastHour > 0) {
    messages.push(["failed", `${findings.failedLastHour} publish job(s) failed in the last hour.`]);
  }
  if (findings.recovered && (findings.recovered.parked || findings.recovered.requeued)) {
    messages.push(["recovered", `Recovered stuck publish jobs: ${findings.recovered.parked} parked for a status check, ${findings.recovered.requeued} re-queued. A worker may have crashed or Redis lost data.`]);
  }
  const sent: string[] = [];
  for (const [kind, text] of messages) {
    const first = await throttle.set(`adstools:alert:${kind}`, "1", "EX", 3600, "NX");
    if (first !== "OK") continue;
    const r = await send(webhookUrl, text);
    if (r.ok) sent.push(kind);
  }
  return sent;
}
