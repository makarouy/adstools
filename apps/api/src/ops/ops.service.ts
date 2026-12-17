import { Injectable } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { mediaPublicUrl, presign, s3ConfigFromEnv, sendAlert } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { QueueService } from "../queue/queue.service";
import { SettingsService } from "../settings/settings.service";
import { loadConfig } from "../config/configuration";
import { callbackChecklist } from "../social/callback-urls";

type Check = { ok: boolean; ms?: number; detail?: string };

const timed = async (fn: () => Promise<string | void>): Promise<Check> => {
  const t = Date.now();
  try {
    const detail = await fn();
    return { ok: true, ms: Date.now() - t, ...(detail ? { detail } : {}) };
  } catch (err) {
    return { ok: false, ms: Date.now() - t, detail: err instanceof Error ? err.message : String(err) };
  }
};

/** Private/loopback hosts a social platform can never reach. */
function isPrivateHost(host: string): boolean {
  return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0|\[?::1\]?)/i.test(host) || host.endsWith(".local") || host.endsWith(".test");
}

/**
 * Operational checks. Nothing here returns credentials: results carry only
 * status, timings and public URLs.
 */
@Injectable()
export class OpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly settings: SettingsService,
  ) {}

  /** Readiness: every dependency the app needs to accept and publish posts. */
  async readiness() {
    const [database, redis, storage, worker] = await Promise.all([
      timed(async () => { await this.prisma.$queryRaw`SELECT 1`; }),
      timed(async () => { if (!(await this.queue.ping())) throw new Error("no PONG"); }),
      timed(async () => {
        // Signed HEAD of a key that needn't exist: 200/404 prove storage answers and accepts our credentials.
        const res = await fetch(presign(s3ConfigFromEnv(), "HEAD", "health/.ready", 60), { method: "HEAD", signal: AbortSignal.timeout(5000) });
        if (res.status !== 200 && res.status !== 404) throw new Error(`storage answered HTTP ${res.status}`);
      }),
      timed(async () => {
        const beat = await this.queue.workerHeartbeat();
        if (!beat) throw new Error("no worker heartbeat in the last 90 s");
        return `last heartbeat ${beat}`;
      }),
    ]);
    const checks = { database, redis, storage, worker };
    return { ready: Object.values(checks).every((c) => c.ok), checks, timestamp: new Date().toISOString() };
  }

  /**
   * Prove media is fetchable the way social platforms fetch it: upload a probe
   * with the app's credentials, GET the public URL anonymously, compare the
   * bytes, delete the probe. Run from this server — it can't prove the outside
   * internet reaches the URL, so the result also flags URLs that certainly
   * can't be reached (plain HTTP, private hosts).
   */
  async storageCheck() {
    const cfg = s3ConfigFromEnv();
    const key = `health/probe-${Date.now()}-${randomBytes(4).toString("hex")}.txt`;
    const body = `adstools storage probe ${randomBytes(8).toString("hex")}`;
    const publicUrl = mediaPublicUrl(key);
    const parsed = new URL(publicUrl);
    const usesPublicBase = Boolean(process.env.MEDIA_PUBLIC_BASE_URL);
    const warnings: string[] = [];
    if (parsed.protocol !== "https:") warnings.push("The media URL is not HTTPS. Meta and TikTok only fetch media over HTTPS.");
    if (isPrivateHost(parsed.hostname)) warnings.push(`${parsed.hostname} is a private or local host, which social platforms can't reach.`);
    if (!usesPublicBase) warnings.push("MEDIA_PUBLIC_BASE_URL is not set, so providers get 1-hour signed links. Long video processing can outlast them.");

    const upload = await timed(async () => {
      const res = await fetch(presign(cfg, "PUT", key, 120), {
        method: "PUT", headers: { "Content-Type": "text/plain" }, body, signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`upload returned HTTP ${res.status}`);
    });
    let publicFetch: Check & { status?: number; contentType?: string | null; bytesMatch?: boolean } = { ok: false, detail: "skipped: upload failed" };
    if (upload.ok) {
      const t = Date.now();
      try {
        const res = await fetch(publicUrl, { redirect: "follow", signal: AbortSignal.timeout(15_000) });
        const text = await res.text();
        publicFetch = {
          ok: res.ok && text === body, ms: Date.now() - t, status: res.status,
          contentType: res.headers.get("content-type"), bytesMatch: text === body,
          ...(res.ok ? {} : { detail: `anonymous GET returned HTTP ${res.status}` }),
        };
      } catch (err) {
        publicFetch = { ok: false, ms: Date.now() - t, detail: err instanceof Error ? err.message : String(err) };
      }
    }
    const cleanup = upload.ok
      ? await timed(async () => {
        const res = await fetch(presign(cfg, "DELETE", key, 60), { method: "DELETE", signal: AbortSignal.timeout(10_000) });
        if (!res.ok && res.status !== 204) throw new Error(`delete returned HTTP ${res.status}`);
      })
      : { ok: true, detail: "nothing to delete" };

    return {
      ok: upload.ok && publicFetch.ok && warnings.filter((w) => !w.startsWith("MEDIA_PUBLIC_BASE_URL")).length === 0,
      publicUrl: usesPublicBase ? publicUrl : `${parsed.origin}${parsed.pathname} (signed)`,
      upload, publicFetch, cleanup, warnings,
      note: "Checked from this server. Social platforms fetch from their own networks, so the URL must also be reachable from the public internet.",
    };
  }

  /** What to register in each provider portal, and whether its credentials are set. */
  async deployment() {
    const cfg = loadConfig();
    const status = await this.settings.status();
    const configured = (k: string) => status.find((s) => s.key === k)?.configured ?? false;
    const api = new URL(cfg.apiUrl);
    const warnings: string[] = [];
    if (api.protocol !== "https:") warnings.push("API_URL is not HTTPS. Meta, Google and TikTok reject non-HTTPS redirect URIs outside local development.");
    return {
      apiUrl: cfg.apiUrl,
      webUrl: process.env.WEB_URL ?? null,
      callbacks: callbackChecklist(cfg.apiUrl),
      credentials: {
        meta: configured("META_APP_ID") && configured("META_APP_SECRET"),
        youtube: configured("GOOGLE_CLIENT_ID") && configured("GOOGLE_CLIENT_SECRET"),
        tiktok: configured("TIKTOK_CLIENT_KEY") && configured("TIKTOK_CLIENT_SECRET"),
      },
      queue: await this.queue.publishingCounts().catch(() => null),
      warnings,
    };
  }

  async testAlert(): Promise<{ sent: boolean; error?: string }> {
    const url = await this.settings.get("ALERT_WEBHOOK_URL");
    if (!url) return { sent: false, error: "ALERT_WEBHOOK_URL is not set." };
    const r = await sendAlert(url, "Test alert from Admin → Deployment. Alerts are working.");
    return r.ok ? { sent: true } : { sent: false, error: r.error ?? `webhook answered HTTP ${r.status}` };
  }
}
