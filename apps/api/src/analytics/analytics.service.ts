import { ForbiddenException, Injectable } from "@nestjs/common";
import { decryptSecret, encryptSecret, facebook, instagram, youtube, tiktok } from "@socialflow/shared";
import { PrismaService } from "../prisma/prisma.service";
import { WorkspacesService } from "../workspaces/workspaces.service";
import { EntitlementsService } from "../billing/entitlements.service";
import { SettingsService } from "../settings/settings.service";

/**
 * Analytics over published posts. `refresh` pulls engagement metrics from each
 * platform's OFFICIAL insights API and stores a point-in-time snapshot per
 * target (values verbatim — nothing computed or fabricated). `summary` reports
 * the latest snapshot per target plus simple sums. Gated by the `analytics`
 * entitlement; access tokens are used locally and never returned.
 */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaces: WorkspacesService,
    private readonly entitlements: EntitlementsService,
    private readonly settings: SettingsService,
  ) {}

  private async assertAnalyticsEntitled(workspaceId: string): Promise<void> {
    const limit = await this.entitlements.limit(workspaceId, "analytics");
    if (limit === 0) {
      throw new ForbiddenException("Analytics isn't included in your plan. Upgrade to enable it.");
    }
  }

  /** Pull fresh metrics for every published target and store snapshots. */
  async refresh(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "ANALYST");
    await this.assertAnalyticsEntitled(workspaceId);

    const targets = await this.prisma.postTarget.findMany({
      where: { post: { workspaceId }, status: "PUBLISHED" },
      include: {
        job: { include: { result: true } },
        socialProfile: { include: { socialAccount: true } },
      },
      take: 500,
    });

    let updated = 0;
    const failures: { postTargetId: string; error: string }[] = [];
    for (const t of targets) {
      const provider = t.socialProfile.socialAccount.provider;
      // The id to query insights with. For TikTok it is the public video id
      // captured at publish time (publish_id can't read stats); others use the
      // provider media id. No id → skip (e.g. recovered IG, TikTok still private).
      const insightsId = this.insightsIdFor(provider, t);
      if (!insightsId) continue;
      try {
        const metrics = await this.fetchMetrics(provider, insightsId, t);
        await this.prisma.postMetric.create({
          data: { postTargetId: t.id, provider, providerPostId: insightsId, metrics },
        });
        updated++;
      } catch (err) {
        failures.push({ postTargetId: t.id, error: err instanceof Error ? err.message : "insights failed" });
      }
    }
    return { refreshed: updated, failed: failures.length, failures };
  }

  private insightsIdFor(provider: string, target: any): string | null {
    if (provider === "TIKTOK") {
      const meta = (target.job?.result?.responseMetadata ?? {}) as { tiktokPostId?: string };
      return meta.tiktokPostId ?? null;
    }
    return target.job?.result?.providerPostId ?? null;
  }

  private async fetchMetrics(provider: string, insightsId: string, target: any): Promise<Record<string, number>> {
    const profile = target.socialProfile;
    const account = profile.socialAccount;
    if (provider === "FACEBOOK") {
      return { ...(await facebook.getPostInsights(insightsId, this.profileToken(profile))) };
    }
    if (provider === "INSTAGRAM") {
      return { ...(await instagram.getMediaInsights(insightsId, this.profileToken(profile))) };
    }
    if (provider === "YOUTUBE") {
      return { ...(await youtube.getVideoStats(insightsId, await this.youtubeAccessToken(account))) };
    }
    if (provider === "TIKTOK") {
      return { ...(await tiktok.getVideoStats(await this.tiktokAccessToken(account), insightsId)) };
    }
    throw new Error(`Analytics not supported for ${provider}`);
  }

  private async tiktokAccessToken(account: any): Promise<string> {
    if (!account.refreshCiphertext) throw new Error("Reconnect TikTok");
    const [clientKey, clientSecret] = await Promise.all([this.settings.get("TIKTOK_CLIENT_KEY"), this.settings.get("TIKTOK_CLIENT_SECRET")]);
    if (!clientKey || !clientSecret) throw new Error("TikTok is not configured");
    const tokens = await tiktok.refreshAccessToken({
      clientKey,
      clientSecret,
      refreshToken: decryptSecret(account.refreshCiphertext),
    });
    await this.prisma.socialAccount.update({
      where: { id: account.id },
      data: {
        tokenCiphertext: encryptSecret(tokens.accessToken),
        refreshCiphertext: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : undefined,
        tokenExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
      },
    });
    return tokens.accessToken;
  }

  private profileToken(profile: any): string {
    const meta = (profile.metadata ?? {}) as { tokenCiphertext?: string };
    if (!meta.tokenCiphertext) throw new Error("Reconnect this account to read insights");
    return decryptSecret(meta.tokenCiphertext);
  }

  private async youtubeAccessToken(account: any): Promise<string> {
    if (!account.refreshCiphertext) throw new Error("Reconnect YouTube");
    const [clientId, clientSecret] = await Promise.all([this.settings.get("GOOGLE_CLIENT_ID"), this.settings.get("GOOGLE_CLIENT_SECRET")]);
    if (!clientId || !clientSecret) throw new Error("YouTube is not configured");
    const tokens = await youtube.refreshAccessToken({
      clientId,
      clientSecret,
      refreshToken: decryptSecret(account.refreshCiphertext),
    });
    await this.prisma.socialAccount.update({
      where: { id: account.id },
      data: {
        tokenCiphertext: encryptSecret(tokens.accessToken),
        tokenExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
      },
    });
    return tokens.accessToken;
  }

  /** Latest snapshot per published target, plus per-metric totals. */
  async summary(workspaceId: string, userId: string) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const targets = await this.prisma.postTarget.findMany({
      where: { post: { workspaceId }, status: "PUBLISHED" },
      include: {
        socialProfile: { include: { socialAccount: true } },
        post: { select: { id: true, caption: true } },
        metrics: { orderBy: { fetchedAt: "desc" }, take: 1 },
      },
      take: 500,
    });

    const totals: Record<string, number> = {};
    const rows = targets.map((t) => {
      const latest = t.metrics[0];
      const metrics = (latest?.metrics ?? {}) as Record<string, number>;
      for (const [k, v] of Object.entries(metrics)) {
        if (typeof v === "number") totals[k] = (totals[k] ?? 0) + v;
      }
      return {
        postId: t.post.id,
        caption: typeof t.post.caption === "string" ? t.post.caption.slice(0, 80) : null,
        provider: t.socialProfile.socialAccount.provider,
        profile: t.socialProfile.name,
        metrics,
        fetchedAt: latest?.fetchedAt ?? null,
      };
    });

    return { totals, rows, analyticsEnabled: (await this.entitlements.limit(workspaceId, "analytics")) !== 0 };
  }

  /**
   * Daily trend series per metric. For each (target, day) the latest snapshot
   * is taken, then summed across targets — so each series is the known total
   * for that metric by day. Values are from stored snapshots only.
   */
  async trends(workspaceId: string, userId: string, days = 30) {
    await this.workspaces.requireMember(workspaceId, userId, "VIEWER");
    const since = new Date(Date.now() - days * 86400_000);
    const snaps = await this.prisma.postMetric.findMany({
      where: { postTarget: { post: { workspaceId } }, fetchedAt: { gte: since } },
      orderBy: { fetchedAt: "asc" },
      take: 5000,
    });

    // (day, targetId) → latest metrics that day.
    const latestPerTargetDay = new Map<string, Record<string, number>>();
    for (const s of snaps) {
      const day = new Date(s.fetchedAt).toISOString().slice(0, 10);
      latestPerTargetDay.set(`${day}|${s.postTargetId}`, (s.metrics ?? {}) as Record<string, number>);
    }

    // Sum across targets per day per metric.
    const byDay = new Map<string, Record<string, number>>();
    for (const [key, metrics] of latestPerTargetDay) {
      const day = key.split("|")[0]!;
      const bucket = byDay.get(day) ?? {};
      for (const [k, v] of Object.entries(metrics)) {
        if (typeof v === "number") bucket[k] = (bucket[k] ?? 0) + v;
      }
      byDay.set(day, bucket);
    }

    const dayList = [...byDay.keys()].sort();
    const metricKeys = [...new Set(dayList.flatMap((d) => Object.keys(byDay.get(d)!)))];
    const series = metricKeys.map((metric) => ({
      metric,
      points: dayList.map((date) => ({ date, value: byDay.get(date)![metric] ?? 0 })),
    }));
    return { days: dayList, series };
  }
}
